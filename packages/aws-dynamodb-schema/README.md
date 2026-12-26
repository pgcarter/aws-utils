# @bm8/aws-dynamodb-schema

Describe a single-table DynamoDB design in a `.dynamo` file, then import it to get a typed [`@bm8/aws-dynamodb`](../aws-dynamodb) client, with no generated files.

```
/// A user's membership of a watchlist group, listed under the user in GSI1
entity WatchlistGroupMembership "WATCHLIST_GROUP_MEMBERSHIP" {
  groupId  string
  userId   string
  role     "owner" | "member"

  key   pk GROUP#{groupId}  sk MEMBER#{userId}
  GSI1  pk USER_GROUPS#{userId}  sk GROUP#{groupId}

  query members(groupId) = key begins MEMBER#
  query forUser(userId) = GSI1 begins GROUP#
}
```

```ts
import { createDynamoClient } from '@bm8/aws-dynamodb';
import entities, { type WatchlistGroupMembership } from './table.dynamo';

const db = createDynamoClient({ tableName, entities, getActor });
const memberships: WatchlistGroupMembership[] = await db.WatchlistGroupMembership.forUser({ userId });
```

The default export is the entities map, the same value hand-written `defineEntity` calls would give. Each entity's row type is a named export.

## Types: the TypeScript content mapper

TypeScript 7.1 types the import through a **content mapper**: a program this package ships, which TypeScript runs to turn each `.dynamo` file into TypeScript. Name the package in your `tsconfig.json`:

```json
{
  "compilerOptions": { "strict": true },
  "include": ["src"],
  "contentMappers": [{ "package": "@bm8/aws-dynamodb-schema" }]
}
```

TypeScript only runs a project's mappers when you allow it, because a mapper is code from `node_modules` running on your machine. On the command line, pass `--runExternalCode`:

```sh
tsc --noEmit --runExternalCode
```

Without it, `tsc` stops with `error TS18068: Content mappers require the '--runExternalCode' command line flag to be enabled.` Editors using the TypeScript 7 language server ask before running a project's mappers.

With the mapper running, `tsc`:

- types the client: entities, named queries and their `.page()` forms, as for hand-written definitions;
- checks attribute types, including types brought in with `import type` lines, and reports a mistake at its place in the `.dynamo` file;
- checks the schema's rules, reporting each broken one at its place in the `.dynamo` file:
  - a placeholder or query parameter must be an attribute (a mistyped one gets a "did you mean" suggestion);
  - an opaque attribute can't be part of a key;
  - an optional attribute can only be part of a sparse index (`GSI1?`), though a query can take it as a parameter;
  - a query must use one of the entity's indexes, can't have an operation's name (`get`, `create` and so on), and has exactly the parameters its index's partition key and condition need;
  - a query's condition must be able to match its index's sort key.

  A broken rule shows as `error TS2345: Argument of type '"<the rule>"' is not assignable to parameter of type 'never'.`, because the mapper turns each one into a call TypeScript rejects. An entity with a broken rule keeps its row type, but loses its queries until it's fixed;
- reports syntax errors in the `.dynamo` file with their line and column. While a file has one, TypeScript reports nothing else, as with a syntax error in a `.ts` file. An empty placeholder, `{}`, is the exception: the rest of the file is still checked, so completion works inside it.

## Editor support

An editor using the TypeScript 7 language server gets these in `.dynamo` files and the code that uses them:

- **Hover** on an entity, attribute or query shows its `///` comment.
- **Go to definition** from a query call, such as `db.WatchlistGroupMembership.forUser(…)`, goes to the query in the `.dynamo` file, as well as to the library's query method.
- **Completion** inside `{}` offers the entity's attributes.
- **Rename** an attribute, query or entity in the `.dynamo` file, and its uses in `.ts` files change with it. Renaming an attribute from a `.ts` file does the same.

Limits:

- Open a folder that holds the mapper package too: the language server only loads mappers from inside the open workspace. If it doesn't, the `.dynamo` import is untyped, and `tsconfig.json` shows `The content mapper package '@bm8/aws-dynamodb-schema' is outside the open workspace and will not be loaded.` In a monorepo where the package is linked from elsewhere, open the repository's root.
- Renaming an entity from a `.ts` file, at `db.WatchlistGroupMembership`, renames it in the `.dynamo` file and the client calls, but not where its row type is imported (`import { type WatchlistGroupMembership }`). `tsc` reports each of those imports, to fix by hand. Rename entities in the `.dynamo` file instead.
- Hovering a query call in a `.ts` file shows the library's description of query methods, not the query's `///` comment.

## Runtime: loading `.dynamo` files

Each loader turns a `.dynamo` file into the same module: a default export of its entities' definitions. A file with a syntax error fails to load, with each error's line, column and message.

Vite and Vitest use the Vite plugin:

```ts
// vite.config.ts or vitest.config.ts
import dynamo from '@bm8/aws-dynamodb-schema/vite';

export default { plugins: [dynamo()] };
```

esbuild uses the esbuild plugin:

```ts
import dynamo from '@bm8/aws-dynamodb-schema/esbuild';
import { build } from 'esbuild';

await build({ entryPoints: ['src/handler.ts'], bundle: true, plugins: [dynamo()] });
```

Node scripts use the loader, which works with `tsx` too:

```sh
node --import @bm8/aws-dynamodb-schema/register script.js
tsx --import @bm8/aws-dynamodb-schema/register script.ts
```

For a command that starts Node itself, such as the migrate CLI, pass it in `NODE_OPTIONS`:

```sh
NODE_OPTIONS='--import @bm8/aws-dynamodb-schema/register --import tsx' dynamodb-migrate up
```
