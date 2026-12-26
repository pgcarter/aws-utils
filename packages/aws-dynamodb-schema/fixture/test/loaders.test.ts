import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import dynamo from '@bm8/aws-dynamodb-schema/esbuild';
import { build } from 'esbuild';
import { expect, test } from 'vitest';
import { handwritten } from '../src/handwritten.js';
import { makeDb } from './client.js';

const fixture = fileURLToPath(new URL('..', import.meta.url));
const bin = (name: string) => fileURLToPath(new URL(`../node_modules/.bin/${name}`, import.meta.url));
// pnpm links a workspace package's bin at install, before its dist is built, so CI has no .bin link for it.
const migrateCli = fileURLToPath(new URL('../node_modules/@bm8/aws-dynamodb-migrate/dist/cli/bin.js', import.meta.url));
const printScript = 'test/loaders/print.ts';
const nodeLoader = '@bm8/aws-dynamodb-schema/register';
const brokenSchema = 'test/broken/empty-placeholder.dynamo';
const brokenError = 'empty-placeholder.dynamo:3:17: Expected an attribute name inside `{}`';

/** Runs a command in the fixture, and returns what it printed. */
const run = async (command: string, args: string[], env: NodeJS.ProcessEnv = {}) => {
  const { stdout } = await promisify(execFile)(command, args, { cwd: fixture, env: { ...process.env, ...env } });
  return stdout;
};

/** The definitions as a script printed them, against those written by hand. */
const expectHandwritten = (printed: string) =>
  expect(JSON.parse(printed)).toEqual(JSON.parse(JSON.stringify(handwritten)));

/** Bundles an entry point with the esbuild plugin, runs the bundle, and returns what it printed. */
const bundleAndRun = async (entryPoint: string) => {
  // In the fixture, so the bundle's imports of packages resolve.
  const dir = mkdtempSync(`${fixture}bundle-`);
  try {
    const outfile = `${dir}/out.mjs`;
    await build({
      entryPoints: [`${fixture}${entryPoint}`],
      outfile,
      bundle: true,
      platform: 'node',
      format: 'esm',
      packages: 'external',
      logLevel: 'silent',
      plugins: [dynamo()],
    });
    return await run(process.execPath, [outfile]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test('an esbuild bundle gives the same definitions as writing them by hand', async () => {
  expectHandwritten(await bundleAndRun(printScript));
});

test('node --import gives the same definitions as writing them by hand', async () => {
  expectHandwritten(await run(process.execPath, ['--import', nodeLoader, printScript]));
});

test('tsx gives the same definitions as writing them by hand', async () => {
  expectHandwritten(await run(bin('tsx'), ['--import', nodeLoader, printScript]));
});

test('the migrate CLI loads the same definitions from its config, and runs migrations with them', async () => {
  const output = await run(process.execPath, [migrateCli, 'up', '--config', 'test/loaders/dynamodb-migrate.config.ts'], {
    NODE_OPTIONS: `--import ${nodeLoader} --import tsx`,
  });
  // The migration prints the definitions it imported, as one line of JSON.
  expectHandwritten(output.split('\n').find((line) => line.startsWith('{'))!);
  expect(await makeDb(handwritten).WatchlistGroup.get({ groupId: 'from-migration' })).toMatchObject({
    name: 'Made by a migration',
  });
}, 60_000);

test('esbuild reports a syntax error at its place in the .dynamo file', async () => {
  await expect(bundleAndRun(brokenSchema)).rejects.toThrow(brokenError);
});

test('node --import reports a syntax error at its place in the .dynamo file', async () => {
  await expect(
    run(process.execPath, ['--import', nodeLoader, '--eval', `await import('./${brokenSchema}')`]),
  ).rejects.toThrow(brokenError);
});
