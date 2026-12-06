import fs from 'fs';
import path from 'path';
import { TestDatabaseOptions, postgresOptions } from 'src/testing/postgres';
import { DataSource } from 'typeorm';
import { SnakeNamingStrategy } from 'typeorm-naming-strategies';

const TEST_DATABASE = 'six_oclock_test_migrations';

const SYNC_ENUM_VALUES = 1780522564528;
const BEFORE_SYNC_ENUM_VALUES = 1780521051266;
const ADOPT_POST_DELETIONS = 1796553841965;
const BEFORE_ADOPT_POST_DELETIONS = 1788460854809;

let options: TestDatabaseOptions;

const migrationFiles = (upTo?: number): string[] =>
  fs
    .readdirSync(__dirname)
    .filter((name) => /^\d+-.*\.ts$/.test(name))
    .filter(
      (name) => upTo === undefined || parseInt(name.split('-')[0]!) <= upTo,
    )
    .sort()
    .map((name) => path.join(__dirname, name));

const rootSource = (): DataSource => new DataSource(options);

const migrationSource = (upTo?: number): DataSource =>
  new DataSource({
    ...options,
    database: TEST_DATABASE,
    migrations: migrationFiles(upTo),
    namingStrategy: new SnakeNamingStrategy(),
    synchronize: false,
  });

const withRoot = async (statement: string): Promise<void> => {
  const root = rootSource();
  await root.initialize();
  await root.query(statement);
  await root.destroy();
};

const tableNames = async (source: DataSource): Promise<string[]> => {
  const rows: { table_name: string }[] = await source.query(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public' ORDER BY table_name`,
  );
  return rows.map((row) => row.table_name);
};

const enumValues = async (
  source: DataSource,
  typeName: string,
): Promise<string[]> => {
  const rows: { enumlabel: string }[] = await source.query(
    `SELECT enumlabel FROM pg_enum
     JOIN pg_type ON pg_type.oid = pg_enum.enumtypid
     WHERE pg_type.typname = $1
     ORDER BY enumsortorder`,
    [typeName],
  );
  return rows.map((row) => row.enumlabel);
};

const insertTagAlias = (source: DataSource, status: string): Promise<void> =>
  source.query(
    `INSERT INTO tag_aliases
       (id, created_at, updated_at, creator_id, antecedent_name, consequent_name, status)
     VALUES (1, now(), now(), 1, 'antecedent', 'consequent', $1)`,
    [status],
  );

const firstColumn = async (
  source: DataSource,
  statement: string,
): Promise<unknown[]> => {
  const rows: Record<string, unknown>[] = await source.query(statement);
  return rows.map((row) => Object.values(row)[0]);
};

describe('migrations against Postgres', () => {
  let source: DataSource;

  beforeAll(async () => {
    options = await postgresOptions();
  }, 180000);

  beforeEach(async () => {
    await withRoot(`DROP DATABASE IF EXISTS ${TEST_DATABASE} WITH (FORCE)`);
    await withRoot(`CREATE DATABASE ${TEST_DATABASE}`);
  }, 60000);

  afterEach(async () => {
    if (source?.isInitialized) await source.destroy();
    await withRoot(`DROP DATABASE IF EXISTS ${TEST_DATABASE} WITH (FORCE)`);
  }, 60000);

  it('runs every migration up from an empty database', async () => {
    source = migrationSource();
    await source.initialize();

    const applied = await source.runMigrations();

    expect(applied).toHaveLength(migrationFiles().length);
    expect(await tableNames(source)).toEqual(
      expect.arrayContaining([
        'flag_lifecycle',
        'manifests',
        'post_review_episodes',
        'sessions',
        'ticket_lifecycle',
        'tickets',
      ]),
    );
  }, 120000);

  it('runs every migration back down, leaving only its own bookkeeping', async () => {
    source = migrationSource();
    await source.initialize();

    const applied = await source.runMigrations();
    for (let step = 0; step < applied.length; step++) {
      await source.undoLastMigration();
    }

    expect(await tableNames(source)).toEqual(['migrations']);
  }, 120000);

  it('runs up again after a full rollback', async () => {
    source = migrationSource();
    await source.initialize();

    const applied = await source.runMigrations();
    for (let step = 0; step < applied.length; step++) {
      await source.undoLastMigration();
    }
    const reapplied = await source.runMigrations();

    expect(reapplied).toHaveLength(applied.length);
    expect(await tableNames(source)).toEqual(
      expect.arrayContaining(['ticket_lifecycle']),
    );
  }, 120000);

  describe('narrowing the tag relationship enums', () => {
    it('drops approved from the tag alias status values', async () => {
      source = migrationSource(SYNC_ENUM_VALUES);
      await source.initialize();
      await source.runMigrations();

      expect(await enumValues(source, 'tag_aliases_status_enum')).toEqual([
        'active',
        'pending',
        'deleted',
        'retired',
        'processing',
        'queued',
      ]);
    }, 120000);

    it('aborts when an approved tag alias survives', async () => {
      source = migrationSource(BEFORE_SYNC_ENUM_VALUES);
      await source.initialize();
      await source.runMigrations();
      await insertTagAlias(source, 'approved');
      await source.destroy();

      source = migrationSource(SYNC_ENUM_VALUES);
      await source.initialize();

      await expect(source.runMigrations()).rejects.toThrow(
        /invalid input value for enum/,
      );
    }, 120000);

    it('leaves the enum as it was when it aborts', async () => {
      source = migrationSource(BEFORE_SYNC_ENUM_VALUES);
      await source.initialize();
      await source.runMigrations();
      await insertTagAlias(source, 'approved');
      await source.destroy();

      source = migrationSource(SYNC_ENUM_VALUES);
      await source.initialize();
      await expect(source.runMigrations()).rejects.toThrow(
        /invalid input value for enum/,
      );

      expect(await enumValues(source, 'tag_aliases_status_enum')).toContain(
        'approved',
      );
    }, 120000);

    it('passes once no approved row is left', async () => {
      source = migrationSource(BEFORE_SYNC_ENUM_VALUES);
      await source.initialize();
      await source.runMigrations();
      await insertTagAlias(source, 'active');
      await source.destroy();

      source = migrationSource(SYNC_ENUM_VALUES);
      await source.initialize();
      await source.runMigrations();

      expect(await enumValues(source, 'tag_aliases_status_enum')).not.toContain(
        'approved',
      );
    }, 120000);
  });

  it('wipes flags and appeals along with what marks them synced', async () => {
    source = migrationSource(BEFORE_ADOPT_POST_DELETIONS);
    await source.initialize();
    await source.runMigrations();
    await source.query(
      `INSERT INTO labels (id) VALUES ('/flags/1'), ('/appeals/1'), ('/tickets/1')`,
    );
    await source.query(
      `INSERT INTO flags
         (id, creator_id, post_id, is_resolved, reason, created_at, updated_at, type, label_id)
       VALUES (1, 1, 1, false, 'reason', now(), now(), 'flag', '/flags/1')`,
    );
    await source.query(
      `INSERT INTO appeals
         (id, creator_id, disp_id, qtype, reason, response, status, created_at, updated_at, label_id)
       VALUES (1, 1, 1, 'flag', 'reason', '', 'pending', now(), now(), '/appeals/1')`,
    );
    await source.query(
      `INSERT INTO manifests (id, type, start_date, end_date)
       VALUES (1, 'flags', now(), now()), (2, 'appeals', now(), now()), (3, 'tickets', now(), now())`,
    );
    await source.query(
      `INSERT INTO manifest_stamps (target, manifest_id)
       VALUES ('target', 1), ('target', 2), ('target', 3)`,
    );
    await source.query(
      `INSERT INTO contiguity_gaps (type, lower_id, upper_id, start_date, end_date)
       VALUES ('flags', 1, 2, now(), now()), ('appeals', 1, 2, now(), now()), ('tickets', 1, 2, now(), now())`,
    );
    await source.destroy();

    source = migrationSource(ADOPT_POST_DELETIONS);
    await source.initialize();
    await source.runMigrations();

    expect({
      flags: await firstColumn(source, 'SELECT id FROM flags'),
      appeals: await firstColumn(source, 'SELECT id FROM appeals'),
      labels: await firstColumn(source, 'SELECT id FROM labels'),
      manifests: await firstColumn(source, 'SELECT type FROM manifests'),
      stamps: await firstColumn(
        source,
        'SELECT manifest_id FROM manifest_stamps',
      ),
      gaps: await firstColumn(source, 'SELECT type FROM contiguity_gaps'),
    }).toEqual({
      flags: [],
      appeals: [],
      labels: ['/tickets/1'],
      manifests: ['tickets'],
      stamps: [3],
      gaps: ['tickets'],
    });
  }, 120000);
});
