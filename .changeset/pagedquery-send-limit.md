---
'@bm8/aws-dynamodb': patch
---

`pagedQuery` now sends `limit` to DynamoDB as `Limit` (the remaining count on each page) instead of only truncating results client-side. A small `limit` no longer reads, and pays for, a full 1 MB page. Results are unchanged: pages that the entity-type filter shortens are followed until `limit` matching items are collected.
