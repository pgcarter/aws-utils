---
'@bm8/aws-dynamodb-migrate': minor
---

The CLI now records who ran it. (#31)

The config file accepts an optional `actor` string. When it's not set, the CLI
uses `<username>@<hostname>` of the machine running it. The actor is passed to
every core call that writes (`up`, `repair`, `unlock`), so lock and ledger rows,
`status` and `MigrationLockedError` name a real person or job instead of the
fixed `dynamodb-migrate`.

Also documents that checksums are only comparable within one runtime mode, so
each table should be migrated from either the CLI (`.ts` under `tsx`) or Lambda
(compiled `.js`), not both. (#28)
