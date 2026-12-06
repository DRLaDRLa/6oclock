import { Test } from '@nestjs/testing';
import { addHours } from 'date-fns';
import { AuthService } from 'src/auth/auth.service';
import { DateRange } from 'src/common';
import { Job } from 'src/job/job.constants';
import { JobCancelledError, setActiveCheck } from 'src/job/job.utils';

import { PermitTilesService } from './permit-tiles.service';
import { PermitTilesWorker } from './permit-tiles.worker';

const job: Job = { id: 'permits/tiles', name: 'test', data: {} };

const NOW = new Date('2024-03-01T00:00:00Z');
const REVIEW_PERIOD_DAYS = 3;

const hours = (start: string, count: number): Date[] =>
  Array.from({ length: count }, (_, index) => addHours(new Date(start), index));

describe('PermitTilesWorker', () => {
  let worker: PermitTilesWorker;
  let derive: jest.Mock;
  let findMissing: jest.Mock;

  beforeEach(async () => {
    jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] });
    setActiveCheck(async () => 'active');
    derive = jest.fn().mockResolvedValue(0);
    findMissing = jest.fn();

    const moduleRef = await Test.createTestingModule({
      providers: [
        PermitTilesWorker,
        { provide: AuthService, useValue: {} },
        {
          provide: PermitTilesService,
          useValue: {
            reviewPeriodDays: REVIEW_PERIOD_DAYS,
            getRanges: jest.fn().mockResolvedValue([
              {
                dateRange: new DateRange({
                  startDate: new Date('2024-01-01T00:00:00Z'),
                  endDate: NOW,
                }),
                updatedAt: NOW,
              },
            ]),
            findMissing,
            derive,
          },
        },
      ],
    }).compile();

    worker = moduleRef.get(PermitTilesWorker);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('derives each settled hour once, at most 30 hours at a time', async () => {
    const settled = [
      ...hours('2024-01-10T00:00:00Z', 3),
      ...hours('2024-01-20T00:00:00Z', 70),
    ];
    findMissing.mockResolvedValue([
      ...settled,
      ...hours('2024-02-28T00:00:00Z', 2),
    ]);

    await worker.runTiling(job);

    const batches = derive.mock.calls.map(([batch]: [Date[]]) => batch);
    expect(batches.flat()).toEqual(settled);
    expect(Math.max(...batches.map((batch) => batch.length))).toBe(30);
  });

  it('stops between batches once the job is no longer active', async () => {
    findMissing.mockResolvedValue(hours('2024-01-20T00:00:00Z', 70));
    derive.mockImplementationOnce(async () => {
      setActiveCheck(async () => 'cancelled');
      return 0;
    });

    await expect(worker.runTiling(job)).rejects.toBeInstanceOf(
      JobCancelledError,
    );
    expect(derive).toHaveBeenCalledTimes(1);
  });
});
