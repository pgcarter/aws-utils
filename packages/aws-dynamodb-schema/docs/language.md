# The `.dynamo` language

A `.dynamo` file describes the entities of one DynamoDB table: their attributes, their keys, the indexes they're in and the queries that read them. It compiles to the definitions `defineEntity` takes in [`@bm8/aws-dynamodb`](../../aws-dynamodb/README.md#defining-entities), so each construct here has a counterpart there.

```
import type { Holding } from './types'

/// A portfolio's value at the end of a year
entity Valuation "VALUATION" noaudit {
  portfolioId  string
  year         number
  basis        "cost" | "market"
  holdings     Holding[]
  note?        string  // free text from the user

  key  pk PORTFOLIO#{portfolioId}  sk YEAR#{year}

  query forPortfolio(portfolioId) = key begins YEAR#
}
```

- [Lines](#lines)
- [Comments](#comments)
- [Imports](#imports)
- [Entities](#entities)
- [Attributes](#attributes)
- [Templates](#templates)
- [The key](#the-key)
- [Indexes](#indexes)
- [Queries](#queries)
- [Rules](#rules)
- [Errors](#errors)

## Lines

Each line is one statement: an import, an entity's first line, an attribute, a key or index, a query, or the `}` that closes an entity. A statement can't span lines, and a line can't hold two statements. Blank lines and indentation don't matter.

A mistake is reported for its line, and reading goes on at the next one, so one typo doesn't hide the rest of the file's mistakes. The exception is an entity's first line: if it can't be read, the entity's body is skipped up to its `}`, and mistakes in it are reported once the first line is fixed.

## Comments

`///` starts a doc comment. It describes the entity, attribute or query on the next line, and can take several lines:

```
/// A portfolio's value at the end of a year.
/// Final once the year's prices are in.
entity Valuation "VALUATION" {
  /// The calendar year, such as 2026
  year  number
  …
}
```

An entity's doc comment becomes its `description` in the definition and in [the table's metadata](../../aws-dynamodb/README.md#describing-the-table). Editors using the TypeScript 7 language server show it on hover over the name in the `.dynamo` file.

`//` starts a plain comment, on a line of its own or after a statement. It runs to the end of the line, and is ignored:

```
  name  string  // shown in the app
  // Set when the owner deletes the group.
  deletedAt?  string
```

Inside a quoted string, `//` is part of the string: `label "// not a comment"` is an attribute whose one value is `// not a comment`.

## Imports

An attribute's type can name a TypeScript type from another module. Bring it in with an `import type` line, written as in TypeScript:

```
import type { Holding } from './types'
import type { Money, Currency } from '../money'
```

Imports come before the first entity, and import only types: a plain `import` line is an error. The path is resolved from the `.dynamo` file, as it would be from a `.ts` file next to it.

Only TypeScript checks an import. `dynamo check` and the loaders keep the type's text, but don't look in the module.

## Entities

```
entity WatchlistGroup "WATCHLIST_GROUP" {
  …
}
```

An entity starts with `entity`, its name, its type and `{`, on one line, and ends with a `}` on a line of its own.

- **The name** is the entity's name on the client, `db.WatchlistGroup`, and its row type's name, `import { type WatchlistGroup } from './table.dynamo'`. It's PascalCase: a capital letter, then letters and digits.
- **The type** is stored in every item's `type` attribute, and names the entity in the table's metadata. It's in double quotes, in upper case: capital letters, digits and `_`, starting with a letter.

An entity's name is unique in the file. Give each entity its own type too, and don't use `DB_METADATA`, which is the type and partition key of [the table's metadata](../../aws-dynamodb/README.md#describing-the-table).

### `noaudit`

By default, writes stamp `createdAt`, `createdBy`, `modifiedAt` and `modifiedBy` on an entity's items. `noaudit`, after the type, turns that off:

```
entity ClosingPrice "CLOSING_PRICE" noaudit {
```

It's `audit: false` in the definition.

### What an entity holds

Inside the braces, in any order, an entity has:

- its [attributes](#attributes);
- exactly one [`key` line](#the-key);
- up to two [index lines](#indexes), `GSI1` and `GSI2`;
- any number of [queries](#queries).

An attribute, index or query name is unique within its entity.

## Attributes

An attribute is a name, a `?` if it's optional, and a TypeScript type:

```
  groupId     string
  deletedAt?  string
  year        number
  final       boolean
```

The name starts with a letter or `_`, followed by letters, digits and `_`. The type is everything after the name up to the end of the line, or up to a `//` comment.

An optional attribute can be missing from an item, and is `deletedAt?: string` in the row type. It can't be part of the table's key, only of a [sparse index](#sparse-indexes).

Names the library manages can't be used: `PK`, `SK`, `GSI1PK`, `GSI1SK`, `GSI2PK`, `GSI2SK`, `type`, and, unless the entity is `noaudit`, `createdAt`, `createdBy`, `modifiedAt` and `modifiedBy`.

A line is read as an attribute only if it isn't another statement, so a few names need care:

- `key` is fine, unless the type's first word is `pk`.
- `query` is fine, unless the type contains `(` or `=`.
- `entity`, `import`, and `GSI` followed by a number can't be attribute names.

### Types

Any TypeScript type can follow the name. How it's described at runtime depends on what it is:

| Type | Example | At runtime |
| --- | --- | --- |
| `string`, `number` or `boolean` | `year  number` | that type |
| A union of string, number or boolean literals | `basis  "cost" \| "market"` | `oneOf` those values |
| Anything else | `holdings  Holding[]` | opaque, keeping the type's text |

A union of literals can use either quote, escapes as in TypeScript, and TypeScript's leading `|`:

```
  level?  1 | 2 | 3
  mood?   | 'calm' | 'it\'s' | "say \"hi\""
```

An opaque type is checked by TypeScript, and shown in the table's metadata as written, but the client can't build a key from it: an opaque attribute can't be in a key or index template. It can be any type TypeScript knows, including one brought in with an [`import type`](#imports) line:

```
  holdings  Holding[]
  tags      Record<string, string | null>
  range     { from: string; to: string }
```

## Templates

A template is how a key is built from an item's attributes: text, with an attribute's name in `{}` where its value goes.

```
GROUP#{groupId}
LISTING#{kind}#{symbol}
{date}#{kind}#{symbol}
GROUP
```

A template is one word, with no spaces. The text outside the braces is kept as it is, and a template with no placeholders, such as `GROUP`, is the same for every item. Each placeholder names an attribute of the entity. Separating parts with `#` is a convention, not a rule, though [`dynamo check`](../README.md#checking-a-schema-dynamo-check) assumes values don't contain `#` when it looks for entities whose keys can be equal.

## The key

The `key` line gives the templates for the table's partition key and sort key:

```
  key  pk GROUP#{groupId}  sk MEMBER#{userId}
```

Every entity has one. Its placeholders name required attributes that aren't opaque. Together, the two templates should tell one item of the entity from another: here, a member of a group.

The client builds an item's keys from its attributes, so calls pass attributes and never keys: `db.WatchlistGroupMembership.get({ groupId, userId })`.

## Indexes

An index line gives the templates for one of the table's global secondary indexes, `GSI1` or `GSI2`, the same way:

```
  GSI1  pk USER_GROUPS#{userId}  sk GROUP#{groupId}
```

The item is stored with `GSI1PK` and `GSI1SK` built from them, and the client rewrites them whenever a write changes an attribute they use.

### Sparse indexes

A `?` after the index's name makes it sparse: an item that lacks any attribute the index uses is left out of it. Only a sparse index can use optional attributes:

```
  source?  string

  GSI2?  pk SOURCE#{source}  sk {date}#{kind}#{symbol}
```

Here a closing price with no `source` isn't in GSI2. The `key` line can't be sparse.

## Queries

A query names a way to read the entity's items, and becomes a method on the client:

```
  query forUser(userId) = GSI1 begins GROUP#
```

```ts
const memberships = await db.WatchlistGroupMembership.forUser({ userId });
```

It's `query`, the query's name, its parameters in parentheses, `=`, the index it reads (`key` for the table, or `GSI1` or `GSI2`), and optionally a condition on that index's sort key:

| Condition | Example | Matches items whose sort key |
| --- | --- | --- |
| none | `query history(kind, symbol) = key` | is anything |
| `begins` | `query members(groupId) = key begins MEMBER#` | starts with the template |
| `equals` | `query on(kind, symbol, date) = key equals PRICE#{date}` | is the template |
| `between … and …` | `query upTo(kind, symbol, date) = key between PRICE# and PRICE#{date}` | is between the two, including both |

A condition's bounds are [templates](#templates), and can use placeholders too. `~` sorts after letters, digits and `#`, so it makes a handy upper bound for "everything from here on":

```
  query fromSourceSince(source, date) = GSI2 between {date}# and ~
```

The parameters are exactly the attributes the query needs: those in the index's partition key template, and those in the condition. Each one is an attribute of the entity, and a caller always gives it, so it can be an optional attribute. Its order doesn't matter, as the client method takes them as an object.

A query's name can't be one of the client's operations: `get`, `create`, `upsert`, `update` or `delete`. Each query also gets a `.page()` form, which reads a page at a time; see [Queries](../../aws-dynamodb/README.md#queries) in the client's README.

Queries aren't filtered by entity type: they return every item that matches the key, whichever entity it belongs to. `dynamo check` warns about a query that can return another entity's items.

## Rules

A file that reads fine can still describe entities the client can't use. These are the rules, each reported at the place it's broken, by `tsc --runExternalCode`, by the editor and by `dynamo check`:

- A placeholder names one of the entity's attributes. A mistyped one gets a "did you mean" suggestion.
- A key or index template has no opaque attributes.
- An optional attribute is only in a sparse index's templates, or in a query's condition or parameters.
- A query reads an index the entity has: `GSI1` needs a `GSI1` line.
- A query isn't named like an operation.
- A query has exactly the parameters it needs, no more and no fewer.
- A query's condition can match its index's sort key. `key begins USER#` can never match `sk MEMBER#{userId}`, so it's an error.

`dynamo check` also reports what only `defineEntity` checks, such as an attribute named like one the library manages, and warns where entities can share items. See [Checking a schema](../README.md#checking-a-schema-dynamo-check).

## Errors

Syntax errors say what was expected, at the line and column where something else was found, or where the line ended. `dynamo check` shows them like this:

```
table.dynamo:4:10: error: Expected a type after `ownerId`, like `ownerId string`
table.dynamo:6:8: error: Expected `pk` and the partition key template
```

While a file has a syntax error, TypeScript reports nothing else about it, as with a syntax error in a `.ts` file. An empty placeholder, `{}`, is the one exception: TypeScript still checks the rest of the file, so that completion inside the braces offers the entity's attributes. The loaders refuse to load a file with any syntax error, `{}` included.
