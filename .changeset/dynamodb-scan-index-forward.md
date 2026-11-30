---
'@bm8/aws-dynamodb': minor
---

`pagedQuery` now accepts an optional `scanIndexForward` boolean, forwarded to
DynamoDB's `ScanIndexForward`. Omitted or `true` keeps the existing ascending
sort-key order; `false` returns items in descending order. `limit` applies after
ordering, so `{ scanIndexForward: false, limit: 1 }` returns the item with the
highest sort key.
