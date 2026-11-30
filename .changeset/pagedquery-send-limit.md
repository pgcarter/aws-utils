---
'@bm8/aws-dynamodb': minor
'@bm8/aws-dynamodb-migrate': patch
---

**Breaking:** `pagedQuery` no longer filters results by entity `type`. It returns every item matched by the key condition, including items of other entities in the same partition. Use `sk` (for example `beginsWith: 'ORDER#'`) or your key design to scope a query to one entity, or check `type` on the results.

`pagedQuery` now sends `limit` to DynamoDB as `Limit` (the remaining count on each page) instead of only truncating results client-side, so a small `limit` no longer reads, and pays for, a full 1 MB page. `limit` must be a positive integer or omitted; `0`, negatives, non-integers, `NaN` and `Infinity` throw a `RangeError` before any request is sent.

`@bm8/aws-dynamodb-migrate` reads the ledger by `type`, so the lock row that shares the `DB_MIGRATE` partition is never reported as a migration.
