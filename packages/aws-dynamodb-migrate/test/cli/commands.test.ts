import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { CliConfig, CliDeps } from '../../src/cli/commands';
import { defaultDeps, dispatch, runNew } from '../../src/cli/commands';
import { noopLogger } from '../../src/logger';

const config: CliConfig = {
  client: { marker: 'user-client' },
  tableName: 'my-table',
  dynamoClient: { marker: 'raw-client' } as never,
  migrationsDir: '/abs/migrations',
  actor: 'alice@laptop',
};

const NOW = new Date('2026-06-13T14:30:00.000Z');

const makeDeps = (overrides: Partial<CliDeps> = {}): CliDeps => ({
  runMigrations: vi.fn(async () => ({ applied: ['20260101T0000'], skipped: [] })),
  status: vi.fn(async () => ({ migrations: [], lock: { held: false } })),
  repair: vi.fn(async () => {}),
  forceUnlock: vi.fn(async () => true),
  writeFile: vi.fn(async () => {}),
  listMigrations: vi.fn(async () => []),
  logger: noopLogger,
  now: () => NOW,
  ...overrides,
});

describe('dispatch — args mapped onto core options', () => {
  it('up forwards client/table/dir and the parsed dryRun flag', async () => {
    const deps = makeDeps();
    await dispatch({ kind: 'up', dryRun: true }, config, deps);

    expect(deps.runMigrations).toHaveBeenCalledTimes(1);
    expect(deps.runMigrations).toHaveBeenCalledWith({
      client: config.client,
      tableName: 'my-table',
      dynamoClient: config.dynamoClient,
      migrationsDir: '/abs/migrations',
      dryRun: true,
      logger: deps.logger,
      actor: { id: 'alice@laptop' },
    });
  });

  it('status calls the read-only core status with the table and dir', async () => {
    const deps = makeDeps();
    await dispatch({ kind: 'status' }, config, deps);

    expect(deps.status).toHaveBeenCalledWith({
      tableName: 'my-table',
      dynamoClient: config.dynamoClient,
      migrationsDir: '/abs/migrations',
    });
  });

  it('new writes the scaffold into migrationsDir under the generated filename', async () => {
    const deps = makeDeps();
    await dispatch({ kind: 'new', description: 'backfill user status' }, config, deps);

    const expectedPath = join('/abs/migrations', '20260613T143000__backfill-user-status.ts');
    expect(deps.listMigrations).toHaveBeenCalledWith('/abs/migrations');
    expect(deps.writeFile).toHaveBeenCalledTimes(1);
    const [path, contents] = (deps.writeFile as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(path).toBe(expectedPath);
    expect(contents).toContain('export const up = async ({ db }) =>');
  });

  it('new skips to the next free second when the id is already taken (#32)', async () => {
    const deps = makeDeps({
      listMigrations: vi.fn(async () => [
        '20260613T143000__first.ts',
        '20260613T143001__second.ts',
        'README.md',
      ]),
    });
    const path = await runNew({ kind: 'new', description: 'third' }, config, deps);

    expect(path).toBe(join('/abs/migrations', '20260613T143002__third.ts'));
  });

  it('new treats a legacy minute id as taken only for that exact id', async () => {
    // A minute-level id from before seconds were added does not collide with
    // a seconds id, and still sorts before it.
    const deps = makeDeps({ listMigrations: vi.fn(async () => ['20260613T1430__legacy.ts']) });
    const path = await runNew({ kind: 'new', description: 'next' }, config, deps);
    expect(path).toBe(join('/abs/migrations', '20260613T143000__next.ts'));
  });

  it('repair maps the parsed mode onto the core repair primitive', async () => {
    const deps = makeDeps();
    await dispatch({ kind: 'repair', id: '20260101T0000', mode: 'resolve' }, config, deps);

    expect(deps.repair).toHaveBeenCalledWith({
      tableName: 'my-table',
      dynamoClient: config.dynamoClient,
      id: '20260101T0000',
      mode: 'resolve',
      actor: { id: 'alice@laptop' },
    });
  });

  it('unlock calls forceUnlock with the table', async () => {
    const deps = makeDeps();
    await dispatch({ kind: 'unlock' }, config, deps);

    expect(deps.forceUnlock).toHaveBeenCalledWith({
      tableName: 'my-table',
      dynamoClient: config.dynamoClient,
      actor: { id: 'alice@laptop' },
    });
  });
});

describe('defaultDeps.writeFile', () => {
  it('never overwrites an existing file (#32)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dynamodb-migrate-'));
    try {
      const path = join(dir, '20260613T143000__x.ts');
      const { writeFile } = defaultDeps();
      await writeFile(path, 'original');
      await expect(writeFile(path, 'replacement')).rejects.toMatchObject({ code: 'EEXIST' });
      expect(await readFile(path, 'utf8')).toBe('original');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
