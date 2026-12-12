# @bm8/aws-dynamodb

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
