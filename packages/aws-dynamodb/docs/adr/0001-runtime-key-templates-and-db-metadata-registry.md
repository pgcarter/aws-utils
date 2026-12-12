# Runtime key templates are the single source of key patterns, published to a DB_METADATA registry

An entity's key patterns are written once, as runtime string templates in its `defineEntity` config (`keys: { PK: 'USER#{userId}', SK: 'PORTFOLIO#{portfolioId}' }`, plus optional `indexes`). The TypeScript key attribute types are inferred from those templates, and `syncMetadata()` writes them into a reserved, self-describing partition, `PK = DB_METADATA`, so a Query in the AWS console shows every entity, its key templates, and which entities share each GSI.

Before this, key patterns existed only as template-literal types in each entity's attribute type, `defineEntity<'USER', UserAttrs, ['GSI1']>('USER', { indexes: ['GSI1'] })`. Types are erased at runtime, so nothing could describe the table, and any hand-written access-pattern table would drift from the code. Making the template the value, and deriving the type from it, means the documentation and the types can't disagree. The type-parameter form was removed rather than kept alongside, so there is one way to define an entity and every entity can be synced.

The decisions and their reasoning are in the spec, [pgcarter/agent-cc#4](https://github.com/pgcarter/agent-cc/issues/4). In short:

- `defineEntity<Attrs>()(type, config)` is curried so the attribute type is the only explicit type parameter. Placeholders must name an attribute (`{name}`, or `{name:number}` for a numeric part); `_`-prefixed placeholders are label-only; an array of templates is a union; a template with no placeholders is a literal. `sparse: true` makes an index's key attributes optional.
- `DB_METADATA` is reserved as a PK value and as an entity type, following `@bm8/aws-dynamodb-migrate`'s `DB_MIGRATE` convention.
- The partition holds one `TABLE` item, one `ENTITY#<TYPE>` item per entity and one `INDEX#<name>` item per GSI in use, as plain maps and lists for the console's JSON view. Sync writes them all, then deletes any other `DB_METADATA` item. It is idempotent and needs only Query, PutItem and DeleteItem: no Scan, no `DescribeTable`.
- Sync is explicit. Apps call it from their own script after deploy; `createDynamoClient` and Lambda cold starts never write metadata.

## Deviation from the spec

The spec sketched `syncMetadata({ tableName, entities, client })`. The shipped signature is `syncMetadata({ tableName, entities, getActor, client? })`: the `TABLE` item records `syncedBy` "from the caller's actor", and `getActor` is how the client already obtains an actor, so sync takes it the same way rather than inventing a second mechanism.

## Consequences

- Breaking change for every entity definition. Attribute types no longer declare `PK`/`SK`/`GSI*` keys; the library adds them from the templates. `@bm8/aws-dynamodb-migrate`'s ledger and lock entities moved in the same release; `@bm8/aws-dynamodb-streams` needed no change beyond accepting the single `EntityDefinition` type.
- The metadata describes what the code says, not the deployed table. Index names stay fixed at `GSI1` | `GSI2`, physical structure stays in the app's infra, and there is no drift detection or projection info. Adding `DescribeTable`-based checks later would be additive.
- Keys are not validated against their templates at runtime; the guarantee is compile-time only.
- The registry is only as current as the last sync. `syncedAt`, `syncedBy` and `libraryVersion` on the `TABLE` item make staleness visible.
