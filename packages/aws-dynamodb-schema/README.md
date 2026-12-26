# @bm8/aws-dynamodb-schema

Describe a single-table DynamoDB design in a `.dynamo` file, then import it to get a typed [`@bm8/aws-dynamodb`](../aws-dynamodb/README.md) client, with no generated files.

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

The [language reference](docs/language.md) covers every construct, with examples. [ADR-0001](docs/adr/0001-a-schema-language-compiled-to-public-definitions.md) explains why there's a language, and why it's a package of its own.

## Setup

```sh
pnpm add @bm8/aws-dynamodb
pnpm add -D @bm8/aws-dynamodb-schema typescript@^7.1
```

A development dependency suits code that's bundled or tested with the plugins. Code that runs with the Node loader, `--import @bm8/aws-dynamodb-schema/register`, in production needs it as a regular dependency.

Then:

1. Add the content mapper to `tsconfig.json`, and run `tsc` with `--runExternalCode`, so TypeScript types `.dynamo` imports: see [Types](#types-the-typescript-content-mapper).
2. Add the loader for each tool that runs your code: Vite or Vitest, esbuild, or Node and `tsx`. See [Runtime](#runtime-loading-dynamo-files).
3. Set up your editor: see [Editor support](#editor-support).
4. Optionally, run `dynamo check` in CI and `dynamo sync` when you deploy: see [Checking a schema](#checking-a-schema-dynamo-check) and [Publishing a schema](#publishing-a-schema-dynamo-sync).

Projects without TypeScript 7.1 can keep writing `defineEntity` calls. The two can be mixed in one table, and a schema can be moved off `.dynamo` by writing its definitions out by hand.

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

### Highlighting

The package ships a TextMate grammar for `.dynamo` files in `highlighting/`, a folder laid out as a VS Code extension, which WebStorm can also import. It colours keywords, entity and attribute names, attribute types, key templates and their `{placeholders}`, queries and comments.

### WebStorm

WebStorm 2026.3.1 or later types `.dynamo` imports in `.ts` files.

**Highlighting.** Once per project:

1. Open **Settings → Editor → TextMate Bundles** and click **+**.
2. Pick `node_modules/@bm8/aws-dynamodb-schema/highlighting` in your project, then click **OK**.

If `.dynamo` files still look plain, open **Settings → Editor → File Types** and check that `*.dynamo` is under **Files supported via TextMate bundles** and no other file type.

**Typed imports.** WebStorm runs the content mapper through its TypeScript 7 service, as long as that service uses your project's TypeScript:

1. Open **Settings → Languages & Frameworks → TypeScript**.
2. Set **TypeScript** to your project's `node_modules/typescript` (7.1 or later), not **Bundled**, and make sure **TypeScript language service** is ticked.
3. Restart the service from the **Language Services** widget in the status bar.

To check it worked, hover over a query call, such as `forUser` in `db.WatchlistGroupMembership.forUser(…)`: it should show the parameters it takes and the rows it returns. If the `.dynamo` import is underlined with "Cannot find module", the service isn't using TypeScript 7.1.

**Limit.** WebStorm doesn't yet offer hover, go to definition, completion or rename *inside* `.dynamo` files, because it doesn't yet support language features in files from third-party content mappers ([WEB-80756](https://youtrack.jetbrains.com/issue/WEB-80756)). In the schema itself you get highlighting; `tsc --runExternalCode` and `dynamo check` report its mistakes.

### VS Code

Package the highlighting folder as an extension and install it, once per machine and again after upgrading this package:

```sh
cd node_modules/@bm8/aws-dynamodb-schema/highlighting
npx @vscode/vsce package --out ~/dynamo-schema.vsix
code --install-extension ~/dynamo-schema.vsix --force
```

That gives highlighting. Hover, completion and the other features above need VS Code to run TypeScript 7.1's language server rather than its bundled TypeScript.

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

## Checking a schema: `dynamo check`

`dynamo check` checks a `.dynamo` file without TypeScript, for CI or a pre-deploy step:

```sh
dynamo check src/table.dynamo
```

It reports two kinds of problem on stderr, one a line, as `file:line:column: severity: message`:

- **Errors**: syntax errors, and the broken rules `tsc` reports (see above), plus those only `defineEntity` checks, such as an attribute named like one the library manages (`createdAt`, `GSI1PK` and so on), which is reported at the entity's name.
- **Warnings**: places where entities can share items. Two entities whose table keys can be equal, so an item of one can overwrite an item of the other, are reported at the later one's `key` line. A query that can return another entity's items is reported at the query's name:

  ```
  table.dynamo:12:3: warning: Share's key can be the same as Profile's, so either can overwrite the other
  table.dynamo:13:9: warning: forUser can return Profile items too
  ```

  Entities sometimes share keys or queries on purpose, so warnings don't fail the check.

It then prints a summary on stdout, and exits with `1` if there are errors, or `0` if there are only warnings or none. A usage mistake exits with `2`.

What it can't check:

- **Attribute types.** It doesn't run TypeScript, so a type that doesn't exist, or an `import type` line naming something its module doesn't export, is checked only by `tsc --runExternalCode`.
- **Values with `#` in them.** The overlap check assumes every placeholder's value is non-empty and contains no `#`, the usual separator between a key's parts. With that, `USER#{userId}` and `USER#{userId}#SETTINGS` can't be equal, and `{shareId}` can never be `SETTING#…`. A value that breaks the assumption can make entities overlap where no warning was given.
- **Entities with errors.** The overlap check skips an entity with an error, as its keys and queries may not be what was meant. Fix the errors, then check again for warnings.

## Publishing a schema: `dynamo sync`

`dynamo sync` publishes a schema to the table's `DB_METADATA` partition, as [`syncMetadata`](../aws-dynamodb/README.md#describing-the-table) does, in one deploy step with no script:

```sh
dynamo sync src/table.dynamo --table app-table --actor deploy-workflow
```

| Option | |
| --- | --- |
| `--table <name>` | The table to describe. Required. |
| `--actor <id>` | Recorded as `syncedBy: { id }` on the `TABLE` item. Defaults to `<username>@<hostname>`, as for `dynamodb-migrate`. |
| `--endpoint <url>` | Another DynamoDB endpoint, such as DynamoDB Local. |
| `--prune` | Remove metadata for entities that aren't in the file. |

It runs `dynamo check` first. With an error, it writes nothing and exits with `1`. Warnings are shown but don't stop it. It then prints each item it wrote and removed.

The region and credentials come from the environment, as for any AWS SDK client (`AWS_REGION`, `AWS_PROFILE` and so on). It needs Query, PutItem and DeleteItem on the table.

Without `--prune`, a table that describes an entity the file doesn't have isn't changed. `dynamo sync` lists the `ENTITY#` items it would remove, writes nothing, and exits with `1`:

```
app-table has metadata for entities that aren't in src/table.dynamo:
  ENTITY#LEGACY
Nothing was written. Pass --prune to remove them.
```

Pass `--prune` once you've checked those entities are gone. Index metadata isn't guarded the same way: an `INDEX#` item for an index no entity uses any more is removed with or without `--prune`.

**A table that also has hand-written entities** (`defineEntity` calls in TypeScript) shouldn't use `dynamo sync`: it knows only the file's entities, so without `--prune` it refuses every time, and with it, it removes the others' metadata. Call `syncMetadata` from a script with all of them instead:

```ts
import { syncMetadata } from '@bm8/aws-dynamodb';
import schemaEntities from './table.dynamo';
import { handwrittenEntities } from './entities.js';

await syncMetadata({ tableName, entities: { ...schemaEntities, ...handwrittenEntities }, getActor });
```

Run the script with the [loader](#runtime-loading-dynamo-files), such as `tsx --import @bm8/aws-dynamodb-schema/register sync-metadata.ts`.

## Limits

- Typing a `.dynamo` import needs TypeScript 7.1 or later and `--runExternalCode`. Without them, use hand-written definitions.
- One file describes one table, and a `.dynamo` file can't import another. Its `import type` lines import TypeScript types only.
- `dynamo check` and `dynamo sync` take one file at a time.
- The language describes the table, not the calls: updates, conditions and transactions are written with the client.
- Publishing a library whose type declarations refer to `.dynamo` files isn't supported, as its users' TypeScript wouldn't run the mapper. Hand-write a library's definitions.
- Webpack, Rollup without Vite, and Bun have no loader.
- There's no formatter, and the editor extension isn't on the VS Code or JetBrains marketplaces.
- Editor limits are listed under [Editor support](#editor-support), and what `dynamo check` can't check under [Checking a schema](#checking-a-schema-dynamo-check).
