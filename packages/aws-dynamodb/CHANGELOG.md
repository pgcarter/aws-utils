# @bm8/aws-dynamodb

## 0.3.0

### Minor Changes

- 6bfe4fd: **Breaking:** `pagedQuery` no longer filters results by entity `type`. It returns every item matched by the key condition, including items of other entities in the same partition. Use `sk` (for example `beginsWith: 'ORDER#'`) or your key design to scope a query to one entity, or check `type` on the results.

  `pagedQuery` now sends `limit` to DynamoDB as `Limit` (the remaining count on each page) instead of only truncating results client-side, so a small `limit` no longer reads, and pays for, a full 1 MB page. `limit` must be a positive integer or omitted; `0`, negatives, non-integers, `NaN` and `Infinity` throw a `RangeError` before any request is sent.

  `@bm8/aws-dynamodb-migrate` reads the ledger by `type`, so the lock row that shares the `DB_MIGRATE` partition is never reported as a migration.

### Patch Changes

- @bm8/aws-core@0.3.0

## 0.2.0

### Minor Changes

- 64630e7: `pagedQuery` now accepts an optional `scanIndexForward` boolean, forwarded to
  DynamoDB's `ScanIndexForward`. Omitted or `true` keeps the existing ascending
  sort-key order; `false` returns items in descending order. `limit` applies after
  ordering, so `{ scanIndexForward: false, limit: 1 }` returns the item with the
  highest sort key.

### Patch Changes

- @bm8/aws-core@0.2.0

## 0.1.0

### Minor Changes

- 13148a6: Initial public release.

  - `@bm8/aws-dynamodb`: single-table DynamoDB client with typed entities, GSI support, and paginated queries (`put`, `get`, `update`, `upsert`, `pagedQuery`).
  - `@bm8/aws-dynamodb-streams`: typed DynamoDB Streams record processor with per-`(eventName, entityName)` handlers, `batchItemFailures` reporting, and a `toLambdaHandler` adapter.
  - `@bm8/aws-core`: placeholder for shared utilities used across the suite.

### Patch Changes

- Updated dependencies [13148a6]
  - @bm8/aws-core@0.1.0
