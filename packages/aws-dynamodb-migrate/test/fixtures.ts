import type { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { createDynamoClient, defineEntity, type DynamoClient } from '@bm8/aws-dynamodb/next';

export type Actor = { id: string };

export const TEST_ACTOR: Actor = { id: 'tester' };

export const getActor = (): Actor => TEST_ACTOR;

export const userEntity = defineEntity('USER', {
  attributes: {
    userId: { type: 'string' },
    name: { type: 'string' },
    lowerName: { type: 'string' },
    email: { type: 'string' },
    status: { type: 'string', optional: true },
    okMark: { type: 'string', optional: true },
    afterMark: { type: 'string', optional: true },
  },
  key: { PK: 'USER#{userId}', SK: 'USER#{userId}' },
  indexes: { GSI1: { PK: 'USERS', SK: '{lowerName}' } },
  queries: { all: { index: 'GSI1' } },
});

export const entities = { user: userEntity };

export type AppClient = DynamoClient<typeof entities, Actor>;

export const makeUserClient = (tableName: string, client: DynamoDBClient): AppClient =>
  createDynamoClient({ tableName, entities, client, getActor });

export const makeUser = (userId: string, name: string) => ({
  userId,
  name,
  lowerName: name.toLowerCase(),
  email: `${name.toLowerCase()}@example.com`,
});
