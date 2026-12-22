---
"@bm8/aws-dynamodb": minor
"@bm8/aws-dynamodb-streams": minor
"@bm8/aws-dynamodb-migrate": minor
---

**Breaking:** entities are now defined by runtime attributes, and the client
builds every key. Stored items don't change, but
**check first that your key templates rebuild your stored keys exactly**: the
upgrade notes say how, and what to do if they don't.

Follow the
[upgrade notes](https://github.com/pgcarter/aws-utils/blob/main/packages/aws-dynamodb/README.md#upgrading-from-04),
and upgrade all three packages together. The design is in
`packages/aws-dynamodb/docs/adr/0002-runtime-attributes-client-built-keys-named-queries.md`.

`@bm8/aws-dynamodb`:

- `defineEntity(type, { attributes, key, indexes, queries })` replaces
  `defineEntity<Attrs>()(type, { keys, indexes })`. Array templates,
  `{name:number}` and `{_label}` placeholders are gone.
- Operations take attributes instead of `PK` and `SK`. `put` is now `create`,
  which **needs `dynamodb:UpdateItem`** instead of `PutItem`.
- Named queries replace `pagedQuery`. They throw past 10,000 items unless you
  set `max` or `limit`. `.page()` reads a page at a time.
- `delete` no longer has `strict`: a missing item resolves to `undefined`.
- New: conditions (`where`), atomic counters (`add`), transactions, consistent
  reads, and retries when a transaction conflicts.
- `syncMetadata` also publishes attributes and queries, returns what it wrote
  and removed, and takes `prune: false`.
- Changing an attribute an index uses needs all of that index's attributes, and
  throws without them. `update` and `upsert` refuse an item of another entity
  type, or without a `type`.
- `where` only sees stored attributes, not ones filled in from an older item's
  key.
- `buildUpdateExpression` and several types are no longer exported. Use
  `StoredRow` for a row's type.

`@bm8/aws-dynamodb-streams`:

- Takes the new definitions. Images are typed as stored rows, without `PK` and
  `SK`: use `key.PK` instead of `entity.PK`.
- Old and new images fill in attributes that an older item has only in its keys.

`@bm8/aws-dynamodb-migrate`:

- Migrations use the new client. Existing ledgers and locks work as they are;
  see the upgrade notes for migration files you've already applied.
- The `LedgerAttrs` and `LockAttrs` types no longer include `PK` and `SK`.
- A blocked run always rejects with `MigrationLockedError`, even if reading the
  lock's holder fails.
