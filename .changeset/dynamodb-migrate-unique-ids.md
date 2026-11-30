---
'@bm8/aws-dynamodb-migrate': minor
---

Migration ids can no longer collide. (#32)

- `new` now generates ids to the second (`YYYYMMDDThhmmss`), so two migrations
  scaffolded in the same minute get distinct, correctly ordered ids. Existing
  minute-level ids (`YYYYMMDDThhmm`) remain valid and sort chronologically
  among the new ones.
- `new` checks `migrationsDir` and steps forward a second past any id already
  taken, and writes with the `wx` flag so it never overwrites an existing file.
- Discovery throws the new `DuplicateMigrationIdError` (carrying `{ id, names }`)
  if two files share an id, before any migration runs. `runMigrations` and
  `status` both surface it.
