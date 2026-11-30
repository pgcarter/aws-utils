import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { UsageError } from '../../src/cli/args';
import { loadConfig } from '../../src/cli/config';

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dynamodb-migrate-config-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

let configCount = 0;

/**
 * Write a config module exporting the given extra fields alongside the required
 * ones, and return its path. Each gets a unique filename because Node caches ES
 * modules by URL, so re-importing the same path would return the first config.
 */
const writeConfig = async (extra: string): Promise<string> => {
  const path = join(dir, `config-${++configCount}.mjs`);
  await writeFile(
    path,
    `export default { client: {}, tableName: 'my-table', migrationsDir: './migrations'${extra} };\n`,
  );
  return path;
};

describe('loadConfig — actor (#31)', () => {
  it('passes a configured actor through', async () => {
    const config = await loadConfig(dir, await writeConfig(`, actor: 'deploy-bot'`));
    expect(config.actor).toBe('deploy-bot');
  });

  it('defaults to <username>@<hostname> when no actor is configured', async () => {
    const config = await loadConfig(dir, await writeConfig(''));
    expect(config.actor).toBe(`${userInfo().username}@${hostname()}`);
  });

  it('rejects an actor that is not a non-empty string', async () => {
    await expect(loadConfig(dir, await writeConfig(`, actor: ''`))).rejects.toBeInstanceOf(
      UsageError,
    );
    await expect(
      loadConfig(dir, await writeConfig(`, actor: { id: 'x' }`)),
    ).rejects.toBeInstanceOf(UsageError);
  });
});
