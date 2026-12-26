import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { CreateTableCommand, DeleteTableCommand } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { defineEntity, type Entities, syncMetadata } from '@bm8/aws-dynamodb';
import { afterEach, expect, test } from 'vitest';
import { handwritten } from '../src/handwritten.js';
import { dynamoClient } from './client.js';

const fixture = fileURLToPath(new URL('..', import.meta.url));
// pnpm links a workspace package's bin at install, before its dist is built, so CI has no .bin link for it.
const cli = fileURLToPath(new URL('../node_modules/@bm8/aws-dynamodb-schema/dist/cli.js', import.meta.url));

const doc = DynamoDBDocumentClient.from(dynamoClient);
const tables: string[] = [];

/** A table of its own, as everything in a table shares its `DB_METADATA` partition. */
const makeTable = async () => {
  const TableName = `sync-${Math.random().toString(36).slice(2, 10)}`;
  await dynamoClient.send(
    new CreateTableCommand({
      TableName,
      BillingMode: 'PAY_PER_REQUEST',
      AttributeDefinitions: [
        { AttributeName: 'PK', AttributeType: 'S' },
        { AttributeName: 'SK', AttributeType: 'S' },
      ],
      KeySchema: [
        { AttributeName: 'PK', KeyType: 'HASH' },
        { AttributeName: 'SK', KeyType: 'RANGE' },
      ],
    }),
  );
  tables.push(TableName);
  return TableName;
};

afterEach(async () => {
  for (const TableName of tables.splice(0)) await dynamoClient.send(new DeleteTableCommand({ TableName }));
});

/** The table's `DB_METADATA` items, without the time they were written. */
const metadata = async (tableName: string) => {
  const { Items = [] } = await doc.send(
    new QueryCommand({
      TableName: tableName,
      KeyConditionExpression: 'PK = :pk',
      ExpressionAttributeValues: { ':pk': 'DB_METADATA' },
    }),
  );
  return Items.map(({ syncedAt, tableName: _, ...item }) => item);
};

/** Runs `dynamo sync` against DynamoDB Local, and returns its exit code and output. */
const sync = async (file: string, tableName: string, ...args: string[]) => {
  const result: { code?: number; stdout: string; stderr: string } = await promisify(execFile)(
    process.execPath,
    [cli, 'sync', file, '--table', tableName, '--endpoint', process.env.DYNAMODB_TEST_ENDPOINT!, ...args],
    {
      cwd: fixture,
      env: { ...process.env, AWS_REGION: 'local', AWS_ACCESS_KEY_ID: 'local', AWS_SECRET_ACCESS_KEY: 'local' },
    },
  ).catch((error) => error);
  return { code: result.code ?? 0, stdout: result.stdout.trim().split('\n').filter(Boolean), stderr: result.stderr.trim().split('\n').filter(Boolean) };
};

const syncByHand = (tableName: string, entities: Entities) =>
  syncMetadata({ tableName, entities, client: dynamoClient, getActor: () => ({ id: 'deployer' }) });

test('sync writes the same items as syncMetadata with the same entities written by hand', async () => {
  const [bySync, byHand] = [await makeTable(), await makeTable()];
  const { code, stdout } = await sync('src/table.dynamo', bySync, '--actor', 'deployer');
  await syncByHand(byHand, handwritten);
  expect(code).toBe(0);
  expect(await metadata(bySync)).toEqual(await metadata(byHand));
  expect(stdout).toContain('wrote ENTITY#WATCHLIST_GROUP');
});

test('sync checks the schema first, and writes nothing if it has errors', async () => {
  const table = await makeTable();
  const file = 'broken-apps/rules/rules.dynamo';
  const { code, stderr } = await sync(file, table);
  expect(stderr[0]).toBe(`${file}:9:19: error: \`nickname\` is optional, so it can only be part of a sparse index`);
  expect(stderr.at(-1)).toBe(`${file}: 12 errors, so nothing was synced`);
  expect(code).toBe(1);
  expect(await metadata(table)).toEqual([]);
});

const Legacy = defineEntity('LEGACY', {
  attributes: { legacyId: { type: 'string' } },
  key: { PK: 'LEGACY#{legacyId}', SK: 'LEGACY' },
});

test('without --prune, sync lists what it would remove, writes nothing and fails; with it, it removes them', async () => {
  const [table, expected] = [await makeTable(), await makeTable()];
  await syncByHand(table, { ...handwritten, Legacy });
  const before = await metadata(table);

  const refused = await sync('src/table.dynamo', table, '--actor', 'deployer');
  expect(refused.stderr).toEqual([
    `${table} has metadata for entities that aren't in src/table.dynamo:`,
    '  ENTITY#LEGACY',
    'Nothing was written. Pass --prune to remove them.',
  ]);
  expect(refused.code).toBe(1);
  expect(await metadata(table)).toEqual(before);

  const pruned = await sync('src/table.dynamo', table, '--actor', 'deployer', '--prune');
  expect(pruned.code).toBe(0);
  expect(pruned.stdout).toContain('removed ENTITY#LEGACY');
  await syncByHand(expected, handwritten);
  expect(await metadata(table)).toEqual(await metadata(expected));
});
