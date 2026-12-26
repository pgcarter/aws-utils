# @bm8/aws-dynamodb-schema

## 0.6.0

### Minor Changes

- 6dcc09f: First release of `@bm8/aws-dynamodb-schema`: describe a table's entities in a
  `.dynamo` file and import it for a typed `@bm8/aws-dynamodb` client, with no
  generated files.

  - TypeScript 7.1's content mapper types the import, and reports mistakes at
    their place in the `.dynamo` file.
  - Plugins for Vite and esbuild, and a Node loader, load it at runtime.
  - `dynamo check` checks a schema, and `dynamo sync` publishes it to the
    table's metadata.
  - A TextMate grammar gives highlighting in WebStorm and VS Code.

  Start with the
  [README](https://github.com/pgcarter/aws-utils/blob/main/packages/aws-dynamodb-schema/README.md)
  and the
  [language reference](https://github.com/pgcarter/aws-utils/blob/main/packages/aws-dynamodb-schema/docs/language.md).
  The design is in
  `packages/aws-dynamodb-schema/docs/adr/0001-a-schema-language-compiled-to-public-definitions.md`.

### Patch Changes

- Updated dependencies [be774ee]
  - @bm8/aws-dynamodb@0.6.0
