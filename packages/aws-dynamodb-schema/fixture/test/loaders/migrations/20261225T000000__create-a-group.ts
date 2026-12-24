import entities from '../../../src/table.dynamo';
import type config from '../dynamodb-migrate.config.js';

export const up = async ({ db }: { db: (typeof config)['client'] }) => {
  // The definitions as the CLI loaded them, for the test to compare.
  console.log(JSON.stringify(entities));
  if (await db.WatchlistGroup.get({ groupId: 'from-migration' })) return;
  await db.WatchlistGroup.create({ groupId: 'from-migration', ownerId: 'u1', name: 'Made by a migration' });
};
