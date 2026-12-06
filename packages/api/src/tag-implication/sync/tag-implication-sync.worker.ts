import { Injectable, Logger } from '@nestjs/common';
import {
  GetTagImplicationsSearchOrder,
  TagImplication,
  tagImplications,
} from 'src/api';
import { MAX_API_LIMIT } from 'src/api/http/params';
import { AuthService } from 'src/auth/auth.service';
import {
  DateRange,
  LoopGuard,
  PartialDateRange,
  convertKeysToCamelCase,
  hasCreationDate,
  logContiguityGaps,
  logOrderFetch,
  logOrderResult,
  rateLimit,
  resolveWithDate,
} from 'src/common';
import { Job } from 'src/job/job.constants';
import { JobHandler } from 'src/job/job.decorator';
import { ensureActive } from 'src/job/job.utils';
import { ItemType } from 'src/label/label.entity';
import { ManifestService } from 'src/manifest/manifest.service';

import { TagImplicationEntity } from '../tag-implication.entity';
import { TagImplicationSyncService } from './tag-implication-sync.service';

@Injectable()
export class TagImplicationSyncWorker {
  constructor(
    private readonly authService: AuthService,
    private readonly tagImplicationSyncService: TagImplicationSyncService,
    private readonly manifestService: ManifestService,
  ) {}

  private readonly logger = new Logger(TagImplicationSyncWorker.name);
  private readonly type = ItemType.tagImplications;

  // @Cron(CronExpression.EVERY_5_MINUTES)
  @JobHandler({
    id: 'tagImplications/orders',
    description:
      'Fetches tag implications for the date ranges no manifest covers yet.',
    queue: 'default',
    pattern: '*/5 * * * *',
    timeout: 1000 * 60 * 5,
    enabled: false,
  })
  async runOrders(job: Job) {
    const axiosConfig = this.authService.getServerAxiosConfig();
    const recentlyRange = DateRange.recentMonths();

    const orders = await this.manifestService.listOrdersByRange(
      this.type,
      recentlyRange,
    );

    for (let order of orders) {
      const results: TagImplication[] = [];
      const loopGuard = new LoopGuard();
      const inPast = order.inPast;

      while (true) {
        await ensureActive(job);
        const { idRange, dateRange } = order;
        logOrderFetch(this.logger, this.type, order);

        const result = await rateLimit(
          tagImplications(
            loopGuard.iter({
              page: 1,
              limit: MAX_API_LIMIT,
              'search[created_at]': dateRange.toE621RangeString(),
              'search[id]': idRange.toE621RangeString(),
              'search[order]': GetTagImplicationsSearchOrder.id_desc,
            }),
            axiosConfig,
          ),
        );

        const dated = result.filter(hasCreationDate);
        results.push(...dated);

        const stored = await this.tagImplicationSyncService.save(
          dated.map((implication) =>
            TagImplicationEntity.fromTagImplication(implication),
          ),
        );

        logOrderResult(this.logger, this.type, stored);
        const exhausted = result.length < MAX_API_LIMIT;

        order = await this.manifestService.saveResults({
          type: this.type,
          order,
          items: stored,
          bottom: exhausted,
          top: inPast,
        });

        if (exhausted) {
          logContiguityGaps(this.logger, this.type, results);
          break;
        }
      }
    }
    await this.manifestService.mergeInRange(this.type, recentlyRange);
  }

  // @Cron(CronExpression.EVERY_5_MINUTES)
  @JobHandler({
    id: 'tagImplications/refresh',
    description:
      'Re-fetches tag implications that changed since each manifest was last refreshed.',
    queue: 'default',
    pattern: '*/5 * * * *',
    enabled: false,
  })
  async runRefresh(job: Job) {
    const axiosConfig = this.authService.getServerAxiosConfig();
    const manifests = await this.manifestService.list(undefined, {
      type: [this.type],
    });

    for (const manifest of manifests) {
      let refreshDate = manifest.refreshedAt;
      if (!refreshDate) {
        refreshDate = resolveWithDate(
          (await this.tagImplicationSyncService.firstFromId(
            manifest.lowerId,
          )) ?? undefined,
        );
      }
      if (!refreshDate) continue;

      const now = new Date();
      const loopGuard = new LoopGuard();
      let page = 1;

      while (true) {
        await ensureActive(job);
        const rangeString = new PartialDateRange({
          startDate: refreshDate,
        }).toE621RangeString();
        const idString = manifest.idRange.toE621RangeString();

        this.logger.log(
          `Fetching tag implications for refresh date ${rangeString} with ids ${idString}`,
        );

        const result = await rateLimit(
          tagImplications(
            loopGuard.iter({
              page,
              limit: MAX_API_LIMIT,
              'search[updated_at]': rangeString,
              'search[id]': idString,
              'search[order]': GetTagImplicationsSearchOrder.id_desc,
            }),
            axiosConfig,
          ),
        );

        const updated = await this.tagImplicationSyncService.countUpdated(
          result.filter(hasCreationDate).map(convertKeysToCamelCase),
        );

        await this.tagImplicationSyncService.save(
          result
            .filter(hasCreationDate)
            .map((implication) =>
              TagImplicationEntity.fromTagImplication(implication),
            ),
        );

        this.logger.log(`Found ${updated} updated tag implications`);
        const exhausted = result.length < MAX_API_LIMIT;
        if (exhausted) break;
        page++;
      }

      await this.manifestService.save({
        id: manifest.id,
        refreshedAt: now,
      });
    }
  }
}
