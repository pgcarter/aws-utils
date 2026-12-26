---
'@bm8/aws-dynamodb-schema': minor
---

First release of `@bm8/aws-dynamodb-schema`: describe a table's entities in a `.dynamo` file and import it for a typed `@bm8/aws-dynamodb` client, with no generated files. TypeScript 7.1's content mapper types the import, plugins for Vite and esbuild and a Node loader load it at runtime, and the `dynamo` command checks a schema and publishes it to the table's metadata. It ships a TextMate grammar for highlighting in WebStorm and VS Code. See the package's README, language reference and ADR.
