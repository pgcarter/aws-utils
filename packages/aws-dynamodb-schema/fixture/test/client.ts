import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { createDynamoClient, type Entities } from '@bm8/aws-dynamodb';

export const tableName = process.env.DYNAMODB_TEST_TABLE!;

export const dynamoClient = new DynamoDBClient({
  endpoint: process.env.DYNAMODB_TEST_ENDPOINT!,
  region: 'local',
  credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
  maxAttempts: 1,
});

export const getActor = () => ({ id: 'tester' });

export const makeDb = <E extends Entities>(entities: E) =>
  createDynamoClient({ tableName, entities, client: dynamoClient, getActor });
