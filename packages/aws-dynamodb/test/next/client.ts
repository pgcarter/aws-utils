import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { createDynamoClient } from '../../src/next/index.js';
import { getActor } from '../fixtures';
import { entities } from './fixtures';

export const tableName = process.env.DYNAMODB_TEST_TABLE!;

export const makeClient = (endpoint = process.env.DYNAMODB_TEST_ENDPOINT!) =>
  new DynamoDBClient({
    endpoint,
    region: 'local',
    credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
    maxAttempts: 1,
  });

export const makeDb = (client = makeClient()) =>
  createDynamoClient({ tableName, entities, client, getActor });

/** Nothing listens here, so an operation that reaches the network fails with ECONNREFUSED. */
export const offline = makeDb(makeClient('http://127.0.0.1:1'));
