# Attributes are runtime values, the client builds every key, and queries are named

An entity's definition is now a plain value holding everything about it: attributes, key templates, indexes and named queries. The row type is inferred from it, and callers pass attributes, never keys:

```ts
await db.Order.get({ customerId, orderId });
await db.Order.forCustomer({ customerId });
```

[ADR-0001](./0001-runtime-key-templates-and-db-metadata-registry.md) made key templates runtime values, but only used them for types and documentation. Every call still built its keys by hand, and a wrong value in the right shape type-checked and read or wrote the wrong item. Attributes were still erased types, so the metadata couldn't list them. Neither could it say how an entity was meant to be queried.

This supersedes parts of ADR-0001: its template grammar, its curried `defineEntity`, and the order `syncMetadata` works in. Its registry and reserved partition stand.

The decisions within that:

- **Definitions are JSON-like values.** `defineEntity` adds inference and checks, not hidden state, so definitions can also be generated, by a schema file for example. `opaque<T>('…')` covers types that can't be described this way, and keeps their text for the metadata.
- **A simpler template grammar.** A placeholder names an attribute and nothing else. `{day:number}` isn't needed, as the attribute has a type. An array of templates becomes a `oneOf` attribute, and a `{_label}` becomes a real attribute, because the client can only build a key from values it's given.
- **Older items recover those attributes from their keys.** They were never stored, so reads split the key by its template. A key that can be split in more than one way leaves them unset rather than guess, and index keys aren't read at all, so an attribute used only there stays unset too. The alternative was a backfill before upgrading.
- **Index keys follow attributes, without reading first.** A write that touches an index rewrites both its keys, and is refused if it doesn't have all the attributes they need. Reading the item first would cost a request and race with other writes; skipping the index would leave its keys silently out of date.
- **Queries are named in the definition.** Call sites say what they read, not how, and the metadata lists an entity's access patterns. A condition that can't match the sort key is refused when the entity is defined.
- **Reading everything has a ceiling.** `pagedQuery` read every page into one array, however many. The plain form throws past `max`, because returning part of the data silently is worse than failing. `.page()` reads any amount, with a cursor that can go through a browser. It's checked against the query it's used with, but not encrypted.
- **A failed `where` is a result, not an exception.** A conditional write resolves to `undefined`. In a transaction it rejects, as the other writes didn't happen either.
- **Every write checks the entity type.** `create` needs no item to exist; the others refuse an item of another type at the same key.
- **`create` uses UpdateItem.** It returns the stored item, as every other write does, so they share one path. Roles need `dynamodb:UpdateItem` where `put` needed `PutItem`.
- **`syncMetadata` queries before it writes.** With `prune: false` it has to know what it would remove before it changes anything. It then puts every item and deletes the stale ones, as before. It also rejects an entity in the `DB_MIGRATE` partition, which belongs to the migrate package.

The spec is [pgcarter/agent-cc#15](https://github.com/pgcarter/agent-cc/issues/15).

## Consequences

- Breaking for every definition and call, but not for stored items. The old form was removed rather than kept alongside, as in ADR-0001.
- `@bm8/aws-dynamodb-streams` and `@bm8/aws-dynamodb-migrate` take the new definitions in the same release.
- A template has to rebuild an entity's stored keys exactly. An app that stored a formatted value, such as a lowercased email, needs an attribute for it, or the client looks for the wrong key.
- Keys can't be malformed by a caller, but attribute values still aren't validated at runtime.
- There's no filter by entity type, so entities that share a partition need sort keys with different prefixes.
- Where an attribute was filled in from the key, `where` can't see it until the item is written back.
