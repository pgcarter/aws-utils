# @bm8/aws-dynamodb-migrate

## 0.6.0

### Patch Changes

- Updated dependencies [be774ee]
  - @bm8/aws-dynamodb@0.6.0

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

- Updated dependencies [797ea8e]
  - @bm8/aws-dynamodb@0.5.0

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

- Updated dependencies [e96bee0]
  - @bm8/aws-dynamodb@0.4.0

## 0.3.0

### Patch Changes

- 6bfe4fd: **Breaking:** `pagedQuery` no longer filters results by entity `type`. It returns every item matched by the key condition, including items of other entities in the same partition. Use `sk` (for example `beginsWith: 'ORDER#'`) or your key design to scope a query to one entity, or check `type` on the results.

  `pagedQuery` now sends `limit` to DynamoDB as `Limit` (the remaining count on each page) instead of only truncating results client-side, so a small `limit` no longer reads, and pays for, a full 1 MB page. `limit` must be a positive integer or omitted; `0`, negatives, non-integers, `NaN` and `Infinity` throw a `RangeError` before any request is sent.

  `@bm8/aws-dynamodb-migrate` reads the ledger by `type`, so the lock row that shares the `DB_MIGRATE` partition is never reported as a migration.

- Updated dependencies [6bfe4fd]
  - @bm8/aws-dynamodb@0.3.0

## 0.2.0

### Minor Changes

- 0d5c825: `runMigrations` now verifies that already-applied migrations have not been edited
  since they ran. Each run re-hashes the on-disk source of every applied migration
  and compares it to the checksum recorded in the ledger when it was applied; a
  mismatch means the file and the data it produced have silently diverged. The new
  `onChecksumMismatch` option controls the reaction: `'warn'` (default) logs the
  mismatch through the logger and proceeds, while `'fail'` rejects with the new
  `ChecksumMismatchError` (identifying the migration and carrying both the expected
  and actual checksums). An unchanged migration triggers neither. The check is
  read-only, so it also runs under `dryRun`.
- b01503b: The CLI now records who ran it. (#31)

  The config file accepts an optional `actor` string. When it's not set, the CLI
  uses `<username>@<hostname>` of the machine running it. The actor is passed to
  every core call that writes (`up`, `repair`, `unlock`), so lock and ledger rows,
  `status` and `MigrationLockedError` name a real person or job instead of the
  fixed `dynamodb-migrate`.

  Also documents that checksums are only comparable within one runtime mode, so
  each table should be migrated from either the CLI (`.ts` under `tsx`) or Lambda
  (compiled `.js`), not both. (#28)

- 4f7599c: Adds the `dynamodb-migrate` CLI — a thin wrapper over the programmatic core,
  exposed via a `bin`. Each command parses its arguments and calls the
  corresponding core capability with a console logger, doing no orchestration of
  its own:

  - `up [--dry-run]` — apply all pending migrations (`--dry-run` reports without mutating).
  - `status` — list every migration as applied / pending / failed and whether the lock is held (read-only).
  - `new <description>` — scaffold a correctly-named `<timestamp>__<description>.ts` migration with a named `up` stub and an idempotency reminder.
  - `repair <id> --retry|--resolve` — map to the core repair modes.
  - `unlock --force` — clear a stale lock via the core force-unlock primitive.

  Also adds a `status({ tableName, migrationsDir })` core primitive returning a
  read-only `{ migrations, lock }` snapshot (the union of on-disk and ledger
  migrations classified by state, plus lock holder), backing the `status` command.
  Configuration is loaded from `dynamodb-migrate.config.{ts,js,mjs}` (or
  `--config <path>`), exporting `{ client, tableName, migrationsDir }`.

- e5957f5: `runMigrations` gains two ergonomics options. `dryRun: true` reports the ordered
  set of migrations that _would_ run (returned in `applied`) but mutates nothing —
  no `up` is executed, no ledger row is written, and the lock is never taken, so a
  dry run is fully read-only and cannot interfere with a real run in progress (the
  same out-of-order / failed-row blocking checks still run, so it faithfully
  reports whether the run would proceed). `logger` is an injectable progress sink
  (`{ info, warn }`) with a silent no-op default (`noopLogger`), reporting which
  migrations are being applied, were applied, or skipped; the CLI will pass a
  console logger and a Lambda a structured one.
- 9c1b9a0: `runMigrations` now handles a migration failure: when an `up` throws it records a
  `status: 'failed'` ledger row, halts the line (no later migration runs), and
  rejects with the new `MigrationFailedError` carrying `{ migration, cause,
appliedBefore }`. A standing `failed` row blocks every subsequent run with the
  same error until a human repairs it. Adds the `repair({ id, mode })` core
  primitive: `retry` deletes the failed row (the migration reverts to pending and
  re-runs from the top — so every `up` MUST be idempotent), `resolve` flips it to
  `applied` (skipped forever).
- 108290e: Lock release is now ownership-aware and never masks a failed run.

  - Each run stamps a unique `runId` on the lock row, and release deletes the lock
    only if that `runId` still matches. A run whose lock was cleared with
    `unlock --force` and re-taken by another run no longer deletes the newer run's
    lock; it leaves it in place and logs a warning. (#29)
  - If a run fails and releasing the lock also fails, the original typed error
    (`MigrationFailedError`, `OutOfOrderError`, …) is what rejects; the release
    failure is logged. After a clean run, a release failure rejects with the new
    `LockReleaseError`, which points at `unlock --force` and carries the underlying
    error on `cause`. (#30)

- 8a8a303: `runMigrations` now takes a concurrency lock before applying anything: a single
  item written into the `DB_MIGRATE` partition with a conditional
  `attribute_not_exists` write. If another run already holds it, the run rejects
  immediately with the new `MigrationLockedError` (carrying the holding actor and
  acquisition time) rather than risk double-applying a migration. The lock is
  released in a `finally`, so it clears after a clean run, a failed migration, and
  an out-of-order reject alike. Adds the `forceUnlock({ tableName })` core
  primitive (returns whether a lock was present) to clear a stale lock left by a
  crashed run — the backing for a future `unlock --force` CLI command.
- 2ef701f: Add `@bm8/aws-dynamodb-migrate`: Flyway-style data migrations for DynamoDB. This
  first slice ships the programmatic core `runMigrations`, which discovers
  `<timestamp>__<description>.ts` migration modules, applies the pending ones in
  ascending order via the forwarded `@bm8/aws-dynamodb` client, records an
  `applied` ledger row (with checksum) per migration in the `DB_MIGRATE`
  partition, and resolves to `{ applied, skipped }`.
- faf5c3e: `runMigrations` now enforces strict ordering: a pending migration older than the
  newest already-applied one (an out-of-order merge) is rejected with the new
  `OutOfOrderError` before anything is applied. Pass `allowOutOfOrder: true` (or
  `strictOrder: false`) to permit it. Adds the `newestApplied` and `findOutOfOrder`
  pure helpers.
- 93263d3: Migration ids can no longer collide. (#32)

  - `new` now generates ids to the second (`YYYYMMDDThhmmss`), so two migrations
    scaffolded in the same minute get distinct, correctly ordered ids. Existing
    minute-level ids (`YYYYMMDDThhmm`) remain valid and sort chronologically
    among the new ones.
  - `new` checks `migrationsDir` and steps forward a second past any id already
    taken, and writes with the `wx` flag so it never overwrites an existing file.
  - Discovery throws the new `DuplicateMigrationIdError` (carrying `{ id, names }`)
    if two files share an id, before any migration runs. `runMigrations` and
    `status` both surface it.

### Patch Changes

- cc22fcb: Adds user-facing documentation: a package `README` (in the style of the other
  `@bm8/aws-*` packages, linked from the root packages table) and an authoring
  guide.

  The README covers what the tool is and isn't (ordered run-once _data_
  migrations, never table/index structure; indexed `pagedQuery` only, no `Scan`;
  forward-only), the `up({ db })` authoring contract, configuration, the full CLI
  surface, the programmatic core, the `{ applied, skipped }` / typed-error
  contract, the operational model (ledger, lock, repair, unlock, status, dry-run,
  checksum verification), and both runtime modes — including the Lambda
  requirement to pre-compile migrations and package the migrations directory as
  on-disk assets.

  The authoring guide (`docs/authoring.md`) documents the filename convention,
  the named-`up` contract, the load-bearing idempotency requirement,
  immutability-once-applied, and the "no enumerating index ⇒ unreachable, by
  design" constraint, with a worked idempotent example.

- Updated dependencies [64630e7]
  - @bm8/aws-dynamodb@0.2.0
