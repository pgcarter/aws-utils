# Runtime key templates are the single source of key patterns, published to a DB_METADATA registry

> **Partly superseded by [ADR-0002](./0002-runtime-attributes-client-built-keys-named-queries.md).** The template grammar, including arrays of templates, and the curried `defineEntity<Attrs>()` are gone, `keys` is now `key`, and callers no longer write keys. `syncMetadata` now queries before it writes, takes `prune` and rejects `DB_MIGRATE` as a partition. The registry, its layout and its reserved partition stand.

An entity's key patterns are written once, as runtime string templates in its `defineEntity` config (`keys: { PK: 'USER#{userId}', SK: 'PORTFOLIO#{portfolioId}' }`, plus optional `indexes`). The TypeScript key attribute types are inferred from those templates, and `syncMetadata()` writes them into a reserved, self-describing partition, `PK = DB_METADATA`, so a Query in the AWS console shows every entity, its key templates, and which entities share each GSI.

Before this, key patterns existed only as template-literal types in each entity's attribute type, `defineEntity<'USER', UserAttrs, ['GSI1']>('USER', { indexes: ['GSI1'] })`. Types are erased at runtime, so nothing could describe the table, and any hand-written access-pattern table would drift from the code. Making the template the value, and deriving the type from it, means the documentation and the types can't disagree. The type-parameter form was removed rather than kept alongside, so there is one way to define an entity and every entity can be synced.

The decisions within that:

- _(Superseded.)_ **Curried `defineEntity<Attrs>()(type, config)`.** TypeScript can't infer some type parameters while others are given explicitly, so the attribute type (which can't be inferred) is supplied to the first call and the type string and templates are inferred by the second. Placeholders must name an attribute (`{name}`, or `{name:number}` for a numeric part), so a template can't silently drift from the attributes it encodes; a placeholder naming no attribute is a compile error at that template. `_`-prefixed placeholders are label-only, for key parts not stored as their own attribute. An array of templates is a union, and a template with no placeholders is a literal. `sparse: true` makes an index's key attributes optional, matching items that stay out of the index.
- **`DB_METADATA` is reserved, as an entity type and as a PK value.** `defineEntity` throws if the type, `keys.PK` (or any template in a PK array) or any index PK template is exactly `DB_METADATA`. Sync deletes every item in that partition it didn't just write, so an entity stored there would be wiped on the next sync, and an entity typed `DB_METADATA` would be indistinguishable from the registry. This follows `@bm8/aws-dynamodb-migrate`'s `DB_MIGRATE` convention of one reserved partition per tool.
- **One item per concern, as plain maps and lists.** The partition holds one `TABLE` item (table name, GSIs in use, entity types, `libraryVersion`, `syncedAt`, `syncedBy`), one `ENTITY#<TYPE>` item per entity (its templates, indexes, audit flag and description) and one `INDEX#<name>` item per GSI in use (its key schema and the entities sharing it). Separate items keep each one small and readable in the console's JSON view, and a Query on the partition returns the lot. `libraryVersion` is embedded at build time, so bundled consumers record it without shipping `package.json`.
- _(Order superseded.)_ **Write all, then delete the rest.** Sync puts every item, then queries the partition and deletes any item it didn't write, so removed entities and unused indexes disappear. It is idempotent and needs only Query, PutItem and DeleteItem on the table: no Scan (consistent with the migrate package's no-Scan rule) and no `DescribeTable`, so a deploy role needs nothing beyond data-plane access.
- **Sync is explicit.** Apps call it from their own script after deploy. `createDynamoClient` and Lambda cold starts never write metadata, because runtime roles shouldn't need write access to the registry, and concurrent cold starts racing to rewrite it would be wasteful and noisy.

The original spec is [pgcarter/agent-cc#4](https://github.com/pgcarter/agent-cc/issues/4), kept for reference.

## Deviation from the spec

The spec sketched `syncMetadata({ tableName, entities, client })`. The shipped signature is `syncMetadata({ tableName, entities, getActor, client? })`: the `TABLE` item records `syncedBy` "from the caller's actor", and `getActor` is how the client already obtains an actor, so sync takes it the same way rather than inventing a second mechanism.

## Consequences

- Breaking change for every entity definition. Attribute types no longer declare `PK`/`SK`/`GSI*` keys; the library adds them from the templates. `@bm8/aws-dynamodb-migrate`'s ledger and lock entities moved in the same release; `@bm8/aws-dynamodb-streams` needed no change beyond accepting the single `EntityDefinition` type.
- The metadata describes what the code says, not the deployed table. Index names stay fixed at `GSI1` | `GSI2`, physical structure stays in the app's infra, and there is no drift detection or projection info. Adding `DescribeTable`-based checks later would be additive.
- Keys are not validated against their templates at runtime; the guarantee is compile-time only.
- The registry is only as current as the last sync. `syncedAt`, `syncedBy` and `libraryVersion` on the `TABLE` item make staleness visible.
