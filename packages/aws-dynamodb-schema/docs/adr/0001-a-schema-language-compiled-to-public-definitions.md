# A `.dynamo` schema language, compiled to the public definition format, in its own package

A table's entities can now be described in a `.dynamo` file and imported for a typed client, with no generated files:

```
entity WatchlistGroupMembership "WATCHLIST_GROUP_MEMBERSHIP" {
  groupId  string
  userId   string

  key   pk GROUP#{groupId}  sk MEMBER#{userId}
  GSI1  pk USER_GROUPS#{userId}  sk GROUP#{groupId}

  query forUser(userId) = GSI1 begins GROUP#
}
```

```ts
import entities from './table.dynamo';
```

[ADR-0002 in `@bm8/aws-dynamodb`](../../../aws-dynamodb/docs/adr/0002-runtime-attributes-client-built-keys-named-queries.md) made an entity's definition one value holding its attributes, keys, indexes and queries. That value is still nested TypeScript objects, and keys, indexes and access patterns, which matter most in a single-table design, are the hardest part of it to read. A `.sql` file gets a real file, typed imports and errors in the right place from tools that ask the database for its schema. DynamoDB has no schema to ask, so the equivalent has to be a file that is itself the schema.

The decisions within that:

- **A custom language, not TypeScript or a data format.** A schema is mostly key templates, indexes and queries, and a line each says them most plainly: `GSI1  pk USER_GROUPS#{userId}  sk GROUP#{groupId}`. A TypeScript DSL is the nested objects again. YAML or JSON would need the templates and queries in strings, with no place for errors, completion or renames inside them. A grammar of our own lets errors point at a placeholder and say what was expected, and lets the editor work inside the braces. It's kept small, and line-based so that one mistake doesn't hide the rest. Attribute types are borrowed whole from TypeScript, including imported ones, rather than inventing a type system.
- **The schema file is the source of truth.** The `.dynamo` file is imported directly: TypeScript 7.1's content mapper types it, and plugins for Vite, esbuild and Node load it. Nothing is generated, so there's no generate step to forget and no output to commit or keep in step. The alternative, generating TypeScript from the file, gives two copies of the schema, and errors and renames in the copy rather than the file. Its metadata in the table is published from the same file, by `dynamo sync`.
- **It compiles to the public definition format.** Every entry point, the mapper, the loaders and the `dynamo` command, shares one parser and one compiler, whose output is exactly what `defineEntity` takes. The client can't tell a `.dynamo` entity from a hand-written one, so the two can be mixed in one table, a schema can be moved off the language by writing its definitions out, and the client, streams and migrate packages need nothing new. It also means the language can only say what definitions can: types the runtime can't describe, such as `Holding[]`, become `opaque` with their text.
- **A separate package, not part of `@bm8/aws-dynamodb`.**
  - The client, and the streams and migrate packages built on it, don't need TypeScript 7.1. Only a project that imports `.dynamo` files does.
  - Hand-written definitions stay the way out. Content mappers are new in TypeScript 7.1 and may change; if they do, a project can drop this package and keep its client.
  - Its parser, mapper, loaders and command are build-time tooling, and stay out of the installs of Lambda functions and other runtime code that only use the client.
  - The language can be released on its own schedule. For now it's versioned in step with the other `@bm8/aws-*` packages, as they all are.

The spec is [pgcarter/agent-cc#16](https://github.com/pgcarter/agent-cc/issues/16).

## Consequences

- Typing a `.dynamo` import needs TypeScript 7.1, `contentMappers` in `tsconfig.json`, and `tsc --runExternalCode`, because TypeScript only runs a mapper from `node_modules` when told to.
- Editors are limited to what the TypeScript 7 language server offers in mapped files. WebStorm types the imports but doesn't yet offer hover, completion or rename inside `.dynamo` files.
- `dynamo check` doesn't run TypeScript, so it can't check attribute types; `tsc` does.
- Publishing a library whose type declarations refer to `.dynamo` files isn't supported. Such a library hand-writes its definitions.
- Updates, conditions and transactions stay in the TypeScript client. The language describes the table, not the calls.
- One file describes one table, and `.dynamo` files can't import each other.
