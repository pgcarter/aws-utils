import { expect, test } from 'vitest';

test.each([
  ['not-an-entity', '1:1', 'Expected an entity, like `entity WatchlistGroup "WATCHLIST_GROUP" {`, or an `import type` line'],
  ['lowercase-name', '1:8', 'Expected a PascalCase entity name, like WatchlistGroup'],
  ['unquoted-type', '1:23', 'Expected the entity\'s type in double quotes and upper case, like "WATCHLIST_GROUP"'],
  ['no-brace', '1:40', 'Expected `noaudit` or `{` after the entity\'s type'],
  ['no-type', '3:10', 'Expected a type after `groupId`, like `groupId string`'],
  ['no-sort-key', '3:26', 'Expected `sk` and the sort key template'],
  ['unknown-index', '4:3', 'Expected `key`, `GSI1` or `GSI2`: indexes are named GSI1 or GSI2'],
  ['unclosed-placeholder', '3:17', 'Expected `}` to close the placeholder'],
  ['empty-placeholder', '3:17', 'Expected an attribute name inside `{}`'],
  ['unknown-condition', '4:32', 'Expected `begins`, `equals` or `between` after `key`'],
  ['between-without-and', '4:42', 'Expected `and` and the upper bound'],
  ['no-key', '1:8', 'Expected a key line in WatchlistGroup, like `key pk GROUP#{groupId} sk GROUP`'],
  ['unclosed-entity', '1:8', 'Expected `}` to close WatchlistGroup'],
  ['bad-header-then-body', '1:23', 'Expected the entity\'s type in double quotes and upper case, like "WATCHLIST_GROUP"'],
  ['comment-after-key', '3:25', 'Expected `sk` and the sort key template'],
  ['late-import', '5:1', 'Expected `import type` lines before the first entity'],
  ['import-in-entity', '3:3', 'Expected `import type` lines before the first entity'],
])('%s is reported at %s, and nothing else is', async (file, position, message) => {
  const error: Error = await import(`./broken/${file}.dynamo`).then(
    () => expect.unreachable(),
    (error) => error,
  );
  expect(error.message.split('\n').map((line) => line.slice(line.indexOf(`${file}.dynamo:`)))).toEqual([
    `${file}.dynamo:${position}: ${message}`,
  ]);
});

test('an entity defined twice is reported even when the second is left open', async () => {
  // A path TypeScript can't follow, so `tsc` doesn't report this file's errors.
  const file = 'duplicate-unclosed';
  const error: Error = await import(`./broken/${file}.dynamo`).then(
    () => expect.unreachable(),
    (error) => error,
  );
  expect(error.message.split('\n').map((line) => line.slice(line.indexOf('duplicate-unclosed.dynamo:')))).toEqual([
    'duplicate-unclosed.dynamo:5:8: Expected `}` to close WatchlistGroup',
    'duplicate-unclosed.dynamo:5:8: `WatchlistGroup` is already defined',
  ]);
});
