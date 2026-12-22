# @bm8/aws-dynamodb

A small, type-safe client for single-table DynamoDB designs, built on `@aws-sdk/lib-dynamodb`. You describe each entity once: its attributes, its keys and how it's queried. The client infers the row types and builds every key, so your code passes attributes and never writes a `PK` or `SK`.

Upgrading from 0.4? See [the upgrade notes](#upgrading-from-04).

## Install

```sh
pnpm add @bm8/aws-dynamodb
```

## Quickstart

```ts
import { createDynamoClient, defineEntity } from '@bm8/aws-dynamodb';

const Order = defineEntity('ORDER', {
  description: 'An order placed by a customer',
  attributes: {
    customerId: { type: 'string' },
    orderId: { type: 'string' },
    status: { type: { oneOf: ['open', 'shipped'] } },
    total: { type: 'number' },
    note: { type: 'string', optional: true },
  },
  key: { PK: 'CUSTOMER#{customerId}', SK: 'ORDER#{orderId}' },
  indexes: { GSI1: { PK: 'ORDERS#{status}', SK: '{orderId}' } },
  queries: {
    forCustomer: { index: 'key', begins: 'ORDER#' },
    withStatus: { index: 'GSI1' },
  },
});

const db = createDynamoClient({
  tableName: 'app-table',
  entities: { Order },
  getActor: () => ({ userId: 'system' }), // recorded in the audit fields
  // client: new DynamoDBClient({ ... }), // optional: your own region, endpoint or credentials
});

await db.Order.create({ customerId: 'c1', orderId: 'o1', status: 'open', total: 40 });
const order = await db.Order.get({ customerId: 'c1', orderId: 'o1' });
const orders = await db.Order.forCustomer({ customerId: 'c1' });
```

The table's key attributes must be `PK` and `SK`, and its indexes `GSI1` and `GSI2`, keyed by `GSI1PK` / `GSI1SK` and `GSI2PK` / `GSI2SK`. This package doesn't create them.

## Defining entities

`defineEntity(type, definition)` returns a plain value. The type is stored on every item as `type`, and must be uppercase.

### Attributes

| `type` | Row type |
| --- | --- |
| `'string'`, `'number'`, `'boolean'` | the same |
| `{ oneOf: ['open', 'shipped'] }` | `'open' \| 'shipped'` |
| `opaque<string[]>('string[]')` | any other type; the text is shown in [the metadata](#describing-the-table) |

Add `optional: true` if an item may not have the attribute. Values aren't checked at runtime.

These names are managed by the library, so an attribute can't use them: `PK`, `SK`, the index keys, `type`, and the audit fields unless `audit: false`.

### Keys and indexes

A key is a template: text with `{attribute}` placeholders. A placeholder must name a required attribute that isn't opaque; anything else is a compile error.

Add `sparse: true` to an index to use optional attributes in it. An item that lacks one is left out of that index.

```ts
import { defineEntity, opaque } from '@bm8/aws-dynamodb';

const Task = defineEntity('TASK', {
  attributes: {
    taskId: { type: 'string' },
    dueAt: { type: 'string', optional: true },
    labels: { type: opaque<string[]>('string[]') },
  },
  key: { PK: 'TASK#{taskId}', SK: 'TASK' },
  indexes: { GSI1: { PK: 'DUE_TASKS', SK: '{dueAt}#{taskId}', sparse: true } },
  queries: { due: { index: 'GSI1' } },
});
```

`DB_METADATA` is reserved, as a type and as a partition. So is the `DB_MIGRATE` partition if you use [`@bm8/aws-dynamodb-migrate`](../aws-dynamodb-migrate).

### Other options

- `queries`: see [Queries](#queries).
- `audit`: whether writes stamp `createdAt`, `createdBy`, `modifiedAt` and `modifiedBy`. Defaults to `true`.
- `description`: shown in the metadata.

## Operations

Each entity is a property of the client, under the name you gave it in `entities`. `transact` is reserved.

| Operation | If the item exists | If it doesn't |
| --- | --- | --- |
| `create(row)` | fails | creates it |
| `upsert(row, options?)` | merges: attributes you omit are left alone | creates it |
| `update(key, patch, options?)` | changes it | fails |
| `delete(key, options?)` | deletes and returns it | resolves to `undefined` |
| `get(key, { consistent? })` | returns it | resolves to `undefined` |

```ts
const key = { customerId: 'c1', orderId: 'o1' };

await db.Order.upsert({ ...key, status: 'open', total: 45 });
await db.Order.update(key, { status: 'shipped' });
await db.Order.delete(key);
```

- **Rows can be passed back.** `key` and `row` can be a row you just read. Writes ignore attributes the entity doesn't declare.
- **Key attributes can't be updated.** Moving an item to another key is a `delete` and a `create`.
- **Wrong entity.** `upsert`, `update` and `delete` fail if the item at that key is of another entity type. `get` doesn't check.
- **Empty keys.** A key attribute that is missing or empty throws before anything is sent.

`upsert` and `update` also take:

- `remove`: optional attributes to delete, such as `{ remove: ['note'] }`.
- `add`: amounts to add to numbers, such as `{ add: { total: -5 } }`. It's atomic, and an absent number counts from zero. Attributes used in a key can't be added to.
- `where`: see [Conditions](#conditions).

### Index keys follow their attributes

When a write changes an attribute an index uses, the client rewrites that index's keys. It doesn't read the item first, so the write must include every other attribute in that index's templates, apart from the item's own key attributes, or it throws before sending anything. Passing a whole row as `key` doesn't count, as its other attributes may be out of date. Removing an optional attribute takes the item out of any sparse index that uses it.

## Conditions

`where` makes an `upsert`, `update` or `delete` depend on the stored item. If the condition fails, nothing changes and the call resolves to `undefined`:

```ts
const shipped = await db.Order.update(key, { status: 'shipped' }, { where: { equals: { status: 'open' } } });
if (!shipped) console.log('Already shipped, or no such order');
```

Every part you give must pass:

- `absent: 'note'`: the item has no such attribute.
- `equals: { status: 'open' }`: each attribute has that value.
- `compare: [{ attribute: 'total', operator: 'lt', value: 100, orAbsent: true }]`: the stored attribute compared with a value, using `eq`, `ne`, `lt`, `lte`, `gt` or `gte`. An absent attribute fails, unless `orAbsent` is set.

Without a `where`, a failed write throws. `isConditionFailure(error)` recognises that, for example when `create` finds the item already exists.

## Transactions

`transact` applies up to 100 writes, or none of them:

```ts
await db.transact((tx) => [
  tx.Order.create({ customerId: 'c1', orderId: 'o2', status: 'open', total: 10 }),
  tx.Order.update({ customerId: 'c1', orderId: 'o1' }, {}, { add: { total: -10 } }),
  tx.Order.check({ customerId: 'c1', orderId: 'o0' }, { where: { equals: { status: 'shipped' } } }),
]);
```

It has the same `create`, `upsert`, `update` and `delete`, plus `check`, which changes nothing but needs the item to exist and pass its `where`. If any condition fails, `transact` rejects. `conditionFailureIndexes(error)` says which operations failed, by position. An empty list does nothing.

Writes and transactions that conflict with another transaction are retried, up to five attempts in all.

## Queries

A named query reads one partition of the table (`index: 'key'`) or of an index. It can narrow the sort key with one of these templates:

- `begins: 'ORDER#'`
- `equals: 'ORDER#{orderId}'`
- `between: ['ORDER#', 'ORDER#{orderId}']`, which includes both ends

Its parameters are the attributes in the partition's template and in the condition. A condition that could never match the sort key is an error in `defineEntity`.

Queries **aren't filtered by entity type**: they return every item that matches the key. If entities share a partition, give their sort keys different prefixes and use `begins`.

Each query has two forms.

### All the matches

```ts
const orders = await db.Order.forCustomer({ customerId: 'c1' });
const latest = await db.Order.forCustomer({ customerId: 'c1' }, { newestFirst: true, limit: 1 });
```

This reads as many DynamoDB pages as it takes. If there are more than `max` items (10,000 unless you set it), it throws rather than return part of the data or fill memory. A `limit` stops early instead, and DynamoDB reads no more items than that.

### A page at a time

```ts
const { items, next } = await db.Order.forCustomer.page({ customerId: 'c1' }, { limit: 50 });
const more = await db.Order.forCustomer.page({ customerId: 'c1' }, { limit: 50, after: next });
```

`next` is `undefined` when there's nothing left. Only the last page has fewer than `limit` items, and it can be empty.

`next` is a string that's safe in a URL, so an API can hand it to a browser and accept it back. Pass it with the same parameters and order. One that is malformed, or is from another query, partition or order, throws an `InvalidAfterError` before anything is sent, which an API can turn into a 400.

> `next` is encoded, **not encrypted**. Anyone who has it can read the last item's keys, so don't send it to someone who shouldn't see what's in them, such as another user's email address.

### Options

Both forms take `newestFirst`, which reverses the sort key order. Queries on `key` also take `consistent`, to see every write that finished before the query began. DynamoDB can't do that on an index, so there it's a compile error.

## Older items

An item stored before you declared all its key attributes may have some of them only in its `PK` and `SK`. Reads fill them in from there, so you don't need a backfill. An attribute used only in an index's key isn't filled in. If a key could be split in more than one way, the attribute is left unset.

`where` only sees what's stored, so it doesn't match a filled-in attribute until the item has been written back.

Code that gets items without the client, such as a stream handler, can call `recoverKeyAttributes(entity, item)` to do the same. [`@bm8/aws-dynamodb-streams`](../aws-dynamodb-streams) already does.

## Describing the table

`syncMetadata` writes a description of the table into the table itself, so you can make sense of it in the AWS console. Query `PK = DB_METADATA` to see:

- `TABLE`: the table's name, indexes and entity types, this library's version, and when and by whom it was synced.
- `ENTITY#<TYPE>`: an entity's attributes, keys, indexes, queries, `audit` and description, and its name on the client.
- `INDEX#<name>`: an index's key attributes, and the entities that use it.

```ts
import { syncMetadata } from '@bm8/aws-dynamodb';

const { written, removed } = await syncMetadata({
  tableName: 'app-table',
  entities: { Order, Task },
  getActor: () => ({ userId: 'deploy' }),
});
```

Run it from your own script after each deploy: the client never calls it. It can be repeated safely, and returns the sort keys it wrote and removed.

It removes any other item in that partition. If an app might know only some of the table's entities, pass `prune: false`: rather than remove an entity it wasn't given, it throws an error listing them and writes nothing.

It needs `dynamodb:Query`, `PutItem` and `DeleteItem`.

## Permissions

| Used by | Needs |
| --- | --- |
| `create`, `upsert`, `update` | `dynamodb:UpdateItem` |
| `delete` | `dynamodb:DeleteItem` |
| `get` | `dynamodb:GetItem` |
| queries | `dynamodb:Query`, on the table and its indexes |
| `transact` | the same as its operations |
| `check`, or an `update` with nothing to change, in `transact` | `dynamodb:ConditionCheckItem` |

## Upgrading from 0.4

Definitions and calls change; **stored items don't**. You don't need a backfill first, and 0.4 can still read what this version writes.

Before:

```ts
type PriceAttrs = { symbol: string; day: number; close: number };

const price = defineEntity<PriceAttrs>()('PRICE', {
  keys: { PK: ['LISTING#{symbol}', 'ETP#{symbol}'], SK: 'DAY#{day:number}#{_source}' },
  indexes: { GSI1: { PK: 'PRICES', SK: '{day:number}', sparse: true } },
});

await db.price.put({ PK: 'ETP#VAS', SK: 'DAY#20260101#asx', symbol: 'VAS', day: 20260101, close: 98 });
await db.price.get({ PK: 'ETP#VAS', SK: 'DAY#20260101#asx' });
await db.price.update({ PK: 'ETP#VAS', SK: 'DAY#20260101#asx' }, { close: 99 }, ['GSI1PK', 'GSI1SK']);
await db.price.pagedQuery({ pk: 'ETP#VAS', sk: { beginsWith: 'DAY#' }, scanIndexForward: false, limit: 1 });
```

After:

```ts
const price = defineEntity('PRICE', {
  attributes: {
    kind: { type: { oneOf: ['LISTING', 'ETP'] } }, // was the array of templates
    symbol: { type: 'string' },
    day: { type: 'number' },
    source: { type: 'string' }, // was the label {_source}
    close: { type: 'number' },
    listedDay: { type: 'number', optional: true }, // set it to list the price in GSI1
  },
  key: { PK: '{kind}#{symbol}', SK: 'DAY#{day}#{source}' },
  indexes: { GSI1: { PK: 'PRICES', SK: '{listedDay}', sparse: true } },
  queries: { history: { index: 'key', begins: 'DAY#' } },
});

const key = { kind: 'ETP', symbol: 'VAS', day: 20260101, source: 'asx' } as const;
await db.price.create({ ...key, close: 98 });
await db.price.get(key);
await db.price.update(key, { close: 99 }, { remove: ['listedDay'] });
await db.price.history({ kind: 'ETP', symbol: 'VAS' }, { newestFirst: true, limit: 1 });
```

### First, check your stored keys

**A key must equal its template filled in with the item's own attributes.** 0.4 only checked a key's shape, so your code may have stored something else in it, such as a lowercased email or a padded number:

```ts
await db.user.put({ PK: `USER#${email.toLowerCase()}`, SK: 'USER', email }); // 0.4
```

With `PK: 'USER#{email}'`, the new client would look for `USER#Ann@example.com`, not find `USER#ann@example.com`, and `create` a second item. Give the formatted value its own attribute, such as `emailKey`, and use `USER#{emailKey}`. Older items have it filled in from their key.

### Definitions

- **Attributes** move from a TypeScript type to `attributes`, and `defineEntity` is called once. Use `opaque` for lists, maps and other types.
- **`keys`** is now `key`.
- **`{day:number}`** becomes `{day}`: the attribute's type says it's a number.
- **An array of templates** becomes a `oneOf` attribute holding the part that varies.
- **A label**, `{_source}`, becomes a real attribute. New writes store it, and reads fill it in for older items.
- **A label used only in an index's key** can't be filled in, because reads only look at `PK` and `SK`. Declare it `optional`, and the index `sparse`. Older items stay in the index with the attribute unset. Backfill it, with every other attribute the index uses, before you write any of those: until then such a write throws, and removing the attribute as the error suggests takes the item out of the index.
- **`sparse: true`** now depends on attributes. An item is in the index if it has every attribute the index uses. If you used to leave out `GSI1PK` and `GSI1SK` by choice, key the index on an optional attribute instead. If they're always written, drop `sparse`.

### Calls

| 0.4 | Now |
| --- | --- |
| `put(item)` | `create(row)` |
| `get({ PK, SK })` | `get(key)`, with the key's attributes |
| `upsert({ PK, SK }, patch)` | `upsert(row)`, with every required attribute |
| `update({ PK, SK }, patch, ['note'])` | `update(key, patch, { remove: ['note'] })` |
| `delete({ PK, SK }, { strict: true })` | `delete(key)`, then check for `undefined` |
| `pagedQuery({ pk, sk, scanIndexForward: false })` | a named query, with `newestFirst: true` |
| `sk: { lt }`, `lte`, `gt` or `gte` | a query with `between`, which includes both ends |

- **`create` needs `dynamodb:UpdateItem`.** `put` used PutItem. Update your roles before you deploy, and see [Permissions](#permissions) for transactions.
- **Large results throw.** `pagedQuery` read any number of items. A query now throws past 10,000 unless you raise `max` or set a `limit`; `.page()` reads any amount.
- **Updating part of an index throws.** 0.4 left index keys to you. Now an `update` or `upsert` that changes an attribute an index uses needs [all of that index's attributes](#index-keys-follow-their-attributes). The compiler can't catch this, so check your updates.
- **`update` and `upsert` check the entity type.** They refuse an item of another type, or one stored without a `type`. In 0.4, only `delete` did.
- **`where` only sees stored attributes.** On an older item, it doesn't match one filled in from the key until the item has been written back.
- **Undeclared attributes aren't written.** Declare everything you store.
- **Rows no longer have `PK`, `SK` or index keys in their type.** They're still there at runtime.

### Exports

- `ResolvedEntity` is now `StoredRow<typeof entity, Actor>`, a row as it's read. `EntityAttrs` has no direct replacement: `RowOf` gives the row for a set of `attributes`, without `type` or the audit fields.
- `AnyEntityDefinition` is now `EntityDefinition`. `IndexTemplates` now describes one index, as `IndexKeyTemplates` did.
- `buildUpdateExpression`, `QueryParams`, `SkCondition`, `EntityKey`, `KeyTemplate` and the other types for keys and expressions are no longer exported.
- `syncMetadata` also rejects an entity in the `DB_MIGRATE` partition, and returns what it changed.

### The streams and migrate packages

Upgrade all three packages together.

- **Streams:** pass the new definitions to `createStreamProcessor`. In handlers, use `key.PK` instead of `entity.PK`.
- **Migrate:** existing ledgers and locks work as they are. Its `LedgerAttrs` and `LockAttrs` types no longer include `PK` and `SK`.
- **Old migration files:** those that call `pagedQuery` or pass `PK` and `SK` no longer work, and would fail on a new table. Once every table has applied one, delete its file: the ledger still records it. Editing it instead is reported as a checksum mismatch.

## Testing

The package's tests run against [`amazon/dynamodb-local`](./docker-compose.yml), which they start with Docker:

```sh
pnpm --filter @bm8/aws-dynamodb test
```
