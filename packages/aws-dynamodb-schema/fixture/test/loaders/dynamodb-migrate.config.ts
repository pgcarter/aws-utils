import entities from '../../src/table.dynamo';
import { dynamoClient, makeDb, tableName } from '../client.js';

export default {
  client: makeDb(entities),
  tableName,
  dynamoClient,
  migrationsDir: './migrations',
  actor: 'loaders-test',
};
