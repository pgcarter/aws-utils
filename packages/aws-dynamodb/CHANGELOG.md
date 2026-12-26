# @bm8/aws-dynamodb

## 0.6.0

### Minor Changes

- be774ee: Export `canMatchSortKey` and `OPERATION_NAMES`, so `@bm8/aws-dynamodb-schema` can check `.dynamo` files against the same sort key matching and operation names as `defineEntity`.

### Patch Changes

- @bm8/aws-core@0.6.0

## 0.5.0

### Minor Changes

- 797ea8e: **Breaking:** entities are now defined by runtime attributes, and the client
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

### Patch Changes

- @bm8/aws-core@0.5.0

## 0.4.0

### Minor Changes

- e96bee0: **Breaking:** `defineEntity` now takes runtime key templates, and the old
  type-parameter form is removed. Key attribute types are inferred from the
  templates, so each key pattern is written once. Adds `syncMetadata()`, which
  writes a self-describing `DB_METADATA` partition (one `TABLE` item, one
  `ENTITY#<TYPE>` item per entity, one `INDEX#<name>` item per GSI in use) for
  browsing the table's entities and key patterns in the AWS console. See
  `packages/aws-dynamodb/docs/adr/0001-runtime-key-templates-and-db-metadata-registry.md`.

  Other changes:

  - `DB_METADATA` is reserved: `defineEntity` throws if given it as a type or as
    a partition key template (`keys.PK` or an index PK).
  - New `EntityAttrs<typeof entity>` type helper gives a definition's attribute
    type, keys included.
  - `@bm8/aws-dynamodb-migrate` defines its ledger and lock entities with the new
    form; the `DB_MIGRATE` partition is unchanged.
  - `@bm8/aws-dynamodb-streams` entity maps accept the new definitions; handler
    types are unchanged.

  ### Migrating an entity definition

  Before:

  ```ts
  type UserAttrs = {
    PK: `USER#${string}`;
    SK: `PROFILE#${string}`;
    GSI1PK?: "USERS";
    GSI1SK?: string;
    userId: string;
    name: string;
  };

  const userEntity = defineEntity<"USER", UserAttrs, ["GSI1"]>("USER", {
    indexes: ["GSI1"],
  });
  ```

  After:

  ```ts
  type UserAttrs = {
    userId: string;
    name: string;
  };

  const userEntity = defineEntity<UserAttrs>()("USER", {
    keys: { PK: "USER#{userId}", SK: "PROFILE#{userId}" },
    indexes: { GSI1: { PK: "USERS", SK: "{name}", sparse: true } },
    description: "A registered user",
  });
  ```

  1. Remove `PK`, `SK` and `GSI1PK`/`GSI1SK`/`GSI2PK`/`GSI2SK` from the attribute
     type, and pass it as the only type parameter: `defineEntity<Attrs>()`.
  2. Move the type string and options into the second call, `(type, config)`.
  3. Write each key's template literal type as a template string in `keys`:
     `${string}` becomes `{attrName}` naming the attribute it holds, `${number}`
     becomes `{attrName:number}`, a union becomes an array of templates, and a
     constant stays a plain string. For a key part not stored as its own
     attribute, use a label starting with `_`, e.g. `{_sessionId}`.
  4. Replace `indexes: ['GSI1']` with a map of templates,
     `indexes: { GSI1: { PK, SK } }`. Add `sparse: true` where the index keys
     were optional in the old attribute type.
  5. Keep `audit: false` if you had it. Optionally add a `description`.
  6. Optionally call `syncMetadata({ tableName, entities, getActor })` from a
     post-deploy script. It needs Query, PutItem and DeleteItem on the table.

### Patch Changes

- @bm8/aws-core@0.4.0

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
