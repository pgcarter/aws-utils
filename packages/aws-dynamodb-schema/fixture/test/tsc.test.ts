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

/** How `tsc` shows a broken rule: as a call that takes nothing, with the rule's message. */
const rule = (place: string, message: string) =>
  `rules.dynamo${place}: error TS2345: Argument of type '"${message}"' is not assignable to parameter of type 'never'.`;

test('tsc reports each checking rule at its place in the .dynamo file', async () => {
  expect(await errors('rules')).toEqual([
    rule('(9,19)', '`nickname` is optional, so it can only be part of a sparse index'),
    rule('(9,34)', "`joined` is opaque, so it can't be part of a key"),
    // `nickname` in the sparse GSI2 is fine, and so is a query on it.
    rule('(13,38)', "`ADMIN#` can never match key's sort key, `MEMBER#{userId}`"),
    rule('(14,9)', "`get` is an operation, so it can't name a query"),
    rule('(15,9)', 'inGroup needs the parameter `groupId`'),
    rule('(16,26)', "`userId` isn't used by members"),
    rule('(17,39)', "`OWNER#` to `OWNER#~` can never match key's sort key, `MEMBER#{userId}`"),
    "rules.dynamo(23,18): error TS2551: Property 'groupd' does not exist on type 'Group'. Did you mean 'groupId'?",
    rule('(24,28)', 'Group has no GSI1'),
    rule('(32,39)', "`VALUE#{date}` can never match key's sort key, `PRICE#{date}`"),
    // A parameter is a read of the attribute too, so a typo shows at both places.
    "rules.dynamo(33,23): error TS2551: Property 'dat' does not exist on type 'Price'. Did you mean 'date'?",
    "rules.dynamo(33,48): error TS2551: Property 'dat' does not exist on type 'Price'. Did you mean 'date'?",
    rule('(34,26)', "`colour` isn't used by bySymbol"),
  ]);
}, 60_000);
