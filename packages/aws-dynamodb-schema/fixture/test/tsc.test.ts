import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

const tsc = fileURLToPath(new URL('../node_modules/.bin/tsc', import.meta.url));

/** Type-checks an app in `broken-apps`, which must fail, and returns what `tsc` reported. */
const errors = async (app: string) => {
  const dir = fileURLToPath(new URL(`../broken-apps/${app}`, import.meta.url));
  const failed: { stdout: string } = await promisify(execFile)(
    tsc,
    ['-p', dir, '--runExternalCode', '--pretty', 'false'],
    { cwd: dir },
  ).then(
    () => expect.unreachable(),
    (error) => error,
  );
  return failed.stdout.trim().split('\n');
};

test('tsc reports a syntax error at its place in the .dynamo file', async () => {
  expect(await errors('syntax')).toEqual([
    'syntax.dynamo(3,26): error dynamo1: Expected `sk` and the sort key template',
  ]);
}, 60_000);

test('tsc reports a missing attribute type at its place in the .dynamo file', async () => {
  expect(await errors('missing-type')).toEqual([
    "missing-type.dynamo(1,24): error TS2305: Module '\"./types\"' has no exported member 'Lot'.",
    "missing-type.dynamo(5,16): error TS2552: Cannot find name 'Holdng'. Did you mean 'Holding'?",
    // The names the mapper's own TypeScript uses aren't visible to a schema.
    "missing-type.dynamo(7,16): error TS2304: Cannot find name 'EntityDefinition'.",
  ]);
}, 60_000);
