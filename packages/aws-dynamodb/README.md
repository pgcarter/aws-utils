# @bm8/aws-dynamodb

A small, type-safe wrapper around `@aws-sdk/lib-dynamodb` for single-table DynamoDB designs. You declare your entities once with `defineEntity`, then `createDynamoClient` returns a per-entity client where `put`/`get`/`update`/`upsert`/`pagedQuery` are typed against the entity's attributes and indexes.

## Install

```sh
pnpm add @bm8/aws-dynamodb
```

## Concepts

- **Single table.** All entities live in one table keyed by `PK` / `SK`.
- **Type discriminator.** Every item carries a `type` attribute set from the entity definition. `get`, `update` and `delete` check it, so they only touch items of their own entity. `pagedQuery` does **not** filter by `type`: it returns every item matched by the key condition, so design keys so a query only matches the entity you want, or check `type` yourself.
- **GSIs.** Supported index names are `GSI1` and `GSI2`. Declaring an index on an entity surfaces `GSI1PK` / `GSI1SK` (etc.) as typed attributes you can write and query against.

## Defining entities

Describe each entity's keys as runtime string templates. You write the attribute type; `defineEntity` infers the key attributes (`PK`, `SK`, `GSI1PK`, ...) from the templates, so each key pattern is written once and is also available at runtime for [`syncMetadata`](#syncing-the-db_metadata-registry).

```ts
import { defineEntity } from '@bm8/aws-dynamodb';

type UserAttrs = {
  userId: string;
  name: string;
  email: string;
};

export const userEntity = defineEntity<UserAttrs>()('USER', {
  keys: { PK: 'USER#{userId}', SK: 'USER#{userId}' },
  indexes: { GSI1: { PK: 'USERS', SK: '{_sortName}', sparse: true } },
  description: 'A registered user',
});

type OrderAttrs = {
  userId: string;
  orderId: string;
  total: number;
};

export const orderEntity = defineEntity<OrderAttrs>()('ORDER', {
  keys: { PK: 'USER#{userId}', SK: 'ORDER#{orderId}' },
});

export const entities = { user: userEntity, order: orderEntity };
```

`defineEntity` is curried: `defineEntity<Attrs>()(type, config)`. The attribute type is the only explicit type parameter; everything else is inferred from `config`:

- `keys`: the `PK` and `SK` templates.
- `indexes` (optional): a map from `GSI1` / `GSI2` to `{ PK, SK, sparse? }`. The index's key attributes are `<index>PK` / `<index>SK`. With `sparse: true` they are optional, so items can be left out of the index; otherwise they are required.
- `audit` (optional, default `true`): adds `createdAt`/`createdBy`/`modifiedAt`/`modifiedBy` on writes.
- `description` (optional): a short human description, recorded in the metadata registry.

Templates use this grammar:

| Template | Inferred type |
| --- | --- |
| `'USER#{userId}'` | `` `USER#${string}` `` |
| `'DAY#{day:number}'` | `` `DAY#${number}` `` |
| `['LISTING#{code}', 'ETP#{code}']` | `` `LISTING#${string}` \| `ETP#${string}` `` |
| `'PROFILE'` (no placeholders) | `'PROFILE'` |

A placeholder must name an attribute of `Attrs`, or it is a compile error. A placeholder starting with `_` (e.g. `{_sortName}`) is a label only: use it to document a key part that isn't stored as its own attribute.

The type string must be uppercase (enforced as `Uppercase<TType>`). `DB_METADATA` is reserved: `defineEntity` throws if given it as a type or as a partition key template (`keys.PK`, an element of a `keys.PK` array, or an index PK).

## Creating the client

```ts
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { createDynamoClient } from '@bm8/aws-dynamodb';
import { entities } from './entities';

const db = createDynamoClient({
  tableName: 'app-table',
  entities,
  // recorded as createdBy / modifiedBy on audited entities
  getActor: () => ({ userId: 'system' }),
  // optional: pass your own DynamoDBClient (region, endpoint, credentials, etc.)
  client: new DynamoDBClient({}),
});
```

`db` is shaped as `{ user: EntityOperations, order: EntityOperations }`, one entry per key in `entities`.

## Operations

### `put(entity)`

Writes the full item. The `type` attribute is set automatically from the entity definition; any value you pass for `type` is overwritten.

```ts
await db.user.put({
  PK: 'USER#1',
  SK: 'USER#1',
  GSI1PK: 'USERS',
  GSI1SK: 'alice',
  userId: '1',
  name: 'Alice',
  email: 'alice@example.com',
});
```

### `get(key)`

Reads by primary key. Returns `undefined` if the item does not exist.

```ts
const user = await db.user.get({ PK: 'USER#1', SK: 'USER#1' });
```

### `update(key, patch, remove?)`

Sets the attributes in `patch` and removes the attributes listed in `remove`. Fails if the item does not exist (`attribute_exists(PK)`). The `type` attribute cannot be updated.

```ts
await db.user.update(
  { PK: 'USER#1', SK: 'USER#1' },
  { name: 'Alice B.', GSI1SK: 'alice b.' },
);

// remove optional attributes
await db.user.update(
  { PK: 'USER#1', SK: 'USER#1' },
  {},
  ['GSI1PK', 'GSI1SK'],
);
```

Only attributes typed as optional on the entity are accepted in the `remove` list.

### `upsert(key, patch)`

Like `update`, but creates the item if it does not exist. Sets `type` on insert.

```ts
await db.user.upsert(
  { PK: 'USER#2', SK: 'USER#2' },
  { userId: '2', name: 'Bob', email: 'bob@example.com' },
);
```

### `pagedQuery(params)`

Queries the base table or a GSI, paginating through `LastEvaluatedKey` and returning the accumulated results. No `type` filter is applied: items of other entities that match the key condition are returned too, and are typed as this entity. Narrow with `sk` (e.g. `beginsWith: 'ORDER#'`) when a partition holds several entities.

```ts
// base table — all orders for a user
const orders = await db.order.pagedQuery({
  pk: 'USER#1',
  sk: { beginsWith: 'ORDER#' },
});

// GSI1 — first 50 users alphabetically
const users = await db.user.pagedQuery({
  index: 'GSI1',
  pk: 'USERS',
  sk: { between: ['a', 'm'] },
  limit: 50,
});

// newest-first — pass scanIndexForward: false to reverse sort-key order
const latestOrders = await db.order.pagedQuery({
  pk: 'USER#1',
  sk: { beginsWith: 'ORDER#' },
  scanIndexForward: false,
  limit: 10,
});
```

`scanIndexForward` maps to DynamoDB's `ScanIndexForward`: omitted or `true` returns items in ascending sort-key order, `false` in descending. `limit` applies after ordering, so the example above returns the 10 orders with the highest sort keys.

`sk` accepts one of:

```ts
{ equals: string }
{ beginsWith: string }
{ between: [string, string] }
{ lt: string } | { lte: string } | { gt: string } | { gte: string }
```

`limit` must be a positive integer, or omitted to read every match; any other value throws a `RangeError` before querying. It is sent to DynamoDB as `Limit` (the number still needed on each page), so a small `limit` reads only that many items instead of a full 1 MB page. `pagedQuery` keeps paging until `limit` items are collected or the query is exhausted.

## Syncing the `DB_METADATA` registry

`syncMetadata` writes a self-describing partition, `PK = DB_METADATA`, into the table, generated from the same entities map you give `createDynamoClient`. A Query on that PK in the AWS console shows:

- `SK = TABLE`: the table name, index names, entity types, library version, and `syncedAt` / `syncedBy`.
- `SK = ENTITY#<TYPE>`: one per entity, with its `clientKey`, key templates as written, index templates and `sparse` flags, `audit` and `description`.
- `SK = INDEX#<name>`: one per GSI in use, with its key schema and `usedBy`, every entity on that index and its templates there.

```ts
import { syncMetadata } from '@bm8/aws-dynamodb';
import { entities } from './entities';

await syncMetadata({
  tableName: 'app-table',
  entities,
  // recorded as syncedBy on the TABLE item
  getActor: () => ({ userId: 'deploy' }),
  // optional: pass your own DynamoDBClient
});
```

It writes every item, then deletes any other `DB_METADATA` item, so removed or renamed entities and unused indexes disappear. It is idempotent: run it from your own script after each deploy. It is never called by `createDynamoClient`, so runtime code needs no access to the partition. It needs `dynamodb:Query`, `PutItem` and `DeleteItem` on the table, and never scans or calls `DescribeTable`.

## Testing

The package's tests run against [`amazon/dynamodb-local`](./docker-compose.yml). With the container up:

```sh
pnpm --filter @bm8/aws-dynamodb test
```
