import { readFileSync } from 'node:fs';
import { CreateTableCommand, DeleteTableCommand, type DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDynamoClient, defineEntity, type Entities, opaque, syncMetadata } from '../../src/next/index.js';
import { makeClient } from './client';

// A table of our own, as this partition is shared by everything in a table.
const tableName = `next-sync-metadata-${Math.random().toString(36).slice(2, 10)}`;

const { version } = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as { version: string };

const getActor = () => ({ id: 'deployer' });

const id = { type: 'string' } as const;

const Portfolio = defineEntity('PORTFOLIO', {
  description: 'A user-owned portfolio of transactions',
  attributes: {
    userId: id,
    portfolioId: id,
    mode: { type: { oneOf: ['private', 'shared'] } },
    note: { type: 'string', optional: true },
    tags: { type: opaque<string[]>('string[]') },
  },
  key: { PK: 'USER#{userId}', SK: 'PORTFOLIO#{portfolioId}' },
  indexes: { GSI1: { PK: 'PORTFOLIOS', SK: '{note}', sparse: true } },
  queries: {
    forUser: { index: 'key', begins: 'PORTFOLIO#' },
    noted: { index: 'GSI1' },
  },
});

const Price = defineEntity('PRICE', {
  attributes: { code: id, day: { type: 'number' } },
  key: { PK: 'LISTING#{code}', SK: 'DAY#{day}' },
  indexes: { GSI1: { PK: 'PRICES', SK: 'DAY#{day}' }, GSI2: { PK: 'CODES', SK: '{code}' } },
  queries: { upTo: { index: 'key', between: ['DAY#', 'DAY#{day}'] } },
  audit: false,
});

const entities = { Portfolio, Price };

const ALL = ['ENTITY#PORTFOLIO', 'ENTITY#PRICE', 'INDEX#GSI1', 'INDEX#GSI2', 'TABLE'];

let client: DynamoDBClient;
let doc: DynamoDBDocumentClient;

const sync = (options: { entities: Entities; prune?: boolean }) =>
  syncMetadata({ tableName, client, getActor, ...options });

const readMetadata = async () => {
  const { Items = [] } = await doc.send(
    new QueryCommand({
      TableName: tableName,
      KeyConditionExpression: 'PK = :pk',
      ExpressionAttributeValues: { ':pk': 'DB_METADATA' },
    }),
  );
  return Object.fromEntries(Items.map((item) => [item.SK as string, item]));
};

beforeAll(async () => {
  client = makeClient();
  doc = DynamoDBDocumentClient.from(client);
  await client.send(
    new CreateTableCommand({
      TableName: tableName,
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
});

afterAll(async () => {
  await client.send(new DeleteTableCommand({ TableName: tableName }));
  client.destroy();
});

beforeEach(async () => {
  await sync({ entities: {} });
});

describe('syncMetadata', () => {
  it('describes each entity, including its attributes and queries', async () => {
    await sync({ entities });
    const metadata = await readMetadata();
    expect(metadata['ENTITY#PORTFOLIO']).toEqual({
      PK: 'DB_METADATA',
      SK: 'ENTITY#PORTFOLIO',
      type: 'DB_METADATA',
      entityType: 'PORTFOLIO',
      clientKey: 'Portfolio',
      description: 'A user-owned portfolio of transactions',
      audit: true,
      attributes: {
        userId: { type: 'string' },
        portfolioId: { type: 'string' },
        mode: { type: { oneOf: ['private', 'shared'] } },
        note: { type: 'string', optional: true },
        tags: { type: { opaque: 'string[]' } },
      },
      keys: { PK: 'USER#{userId}', SK: 'PORTFOLIO#{portfolioId}' },
      indexes: { GSI1: { PK: 'PORTFOLIOS', SK: '{note}', sparse: true } },
      queries: {
        forUser: { index: 'key', begins: 'PORTFOLIO#' },
        noted: { index: 'GSI1' },
      },
    });
    expect(metadata['ENTITY#PRICE']).toMatchObject({
      audit: false,
      queries: { upTo: { index: 'key', between: ['DAY#', 'DAY#{day}'] } },
    });
    expect(metadata['ENTITY#PRICE']).not.toHaveProperty('description');
  });

  it('describes the table and the indexes in use', async () => {
    const before = new Date().toISOString();
    await sync({ entities });
    const { TABLE, ...metadata } = await readMetadata();
    expect(TABLE).toEqual({
      PK: 'DB_METADATA',
      SK: 'TABLE',
      type: 'DB_METADATA',
      tableName,
      indexes: ['GSI1', 'GSI2'],
      entityTypes: ['PORTFOLIO', 'PRICE'],
      libraryVersion: version,
      syncedAt: expect.any(String),
      syncedBy: { id: 'deployer' },
    });
    expect(TABLE!.syncedAt >= before).toBe(true);
    expect(metadata['INDEX#GSI1']).toEqual({
      PK: 'DB_METADATA',
      SK: 'INDEX#GSI1',
      type: 'DB_METADATA',
      keySchema: [
        { AttributeName: 'GSI1PK', KeyType: 'HASH' },
        { AttributeName: 'GSI1SK', KeyType: 'RANGE' },
      ],
      usedBy: [
        { entityType: 'PORTFOLIO', PK: 'PORTFOLIOS', SK: '{note}', sparse: true },
        { entityType: 'PRICE', PK: 'PRICES', SK: 'DAY#{day}', sparse: false },
      ],
    });
    expect(metadata['INDEX#GSI2']!.usedBy).toEqual([
      { entityType: 'PRICE', PK: 'CODES', SK: '{code}', sparse: false },
    ]);
  });

  it('returns the sort keys it wrote and removed, removing what is stale', async () => {
    const first = await sync({ entities });
    expect({ written: first.written.toSorted(), removed: first.removed }).toEqual({
      written: ALL,
      removed: [],
    });
    const second = await sync({ entities: { Portfolio } });
    expect(second.written.toSorted()).toEqual(['ENTITY#PORTFOLIO', 'INDEX#GSI1', 'TABLE']);
    expect(second.removed.toSorted()).toEqual(['ENTITY#PRICE', 'INDEX#GSI2']);
    expect(Object.keys(await readMetadata())).toEqual(['ENTITY#PORTFOLIO', 'INDEX#GSI1', 'TABLE']);
  });

  it('is idempotent', async () => {
    const read = async () => {
      await sync({ entities });
      const { TABLE, ...rest } = await readMetadata();
      return { ...rest, TABLE: { ...TABLE, syncedAt: '' } };
    };
    expect(await read()).toEqual(await read());
  });

  it('never touches other partitions', async () => {
    const Item = { PK: 'USER#u1', SK: 'ENTITY#GONE', type: 'USER' };
    await doc.send(new PutCommand({ TableName: tableName, Item }));
    await sync({ entities });
    await sync({ entities: {} });
    const { PK, SK } = Item;
    expect((await doc.send(new GetCommand({ TableName: tableName, Key: { PK, SK } }))).Item).toEqual(Item);
  });

  it('accepts a definition written by hand, with options left undefined', async () => {
    const Plain = {
      ...defineEntity('PLAIN', { attributes: { id }, key: { PK: 'P#{id}', SK: 'P' } }),
      description: undefined,
      attributes: { id: { type: 'string', optional: undefined } },
      indexes: { GSI1: undefined },
    } as const;
    await sync({ entities: { Plain } });
    expect((await readMetadata())['ENTITY#PLAIN']).toMatchObject({
      attributes: { id: { type: 'string' } },
      queries: {},
    });
  });
});

it("doesn't change how other users of the client marshall their writes", async () => {
  const shared = makeClient();
  const db = createDynamoClient({ tableName, entities, client: shared, getActor });
  await syncMetadata({ tableName, client: shared, getActor, entities });
  const tags = [undefined] as unknown as string[];
  const write = db.Portfolio.upsert({ userId: 'u1', portfolioId: 'p1', mode: 'private', tags });
  await expect(write).rejects.toThrow(/undefined/);
});

describe('prune: false', () => {
  it('lists the entities it would remove, and writes nothing', async () => {
    await sync({ entities });
    const before = await readMetadata();
    const renamed = { Other: defineEntity('OTHER', { attributes: { id }, key: { PK: 'O#{id}', SK: 'O' } }) };
    await expect(sync({ entities: renamed, prune: false })).rejects.toThrow(
      /ENTITY#PORTFOLIO, ENTITY#PRICE/,
    );
    expect(await readMetadata()).toEqual(before);
  });

  it('syncs as usual if no entity would go, still removing unused indexes', async () => {
    await sync({ entities: { Portfolio } });
    const Unindexed = { ...Portfolio, indexes: {}, queries: {} };
    const { written, removed } = await sync({ entities: { Portfolio: Unindexed, Price }, prune: false });
    expect(written.toSorted()).toEqual(ALL);
    expect(removed).toEqual([]);
    expect(await sync({ entities: { Portfolio, Price: { ...Price, indexes: {} } }, prune: false })).toMatchObject({
      removed: ['INDEX#GSI2'],
    });
  });
});

describe('definitions that would harm the table', () => {
  const plain = (overrides: object) =>
    ({ ...defineEntity('PLAIN', { attributes: { id }, key: { PK: 'P#{id}', SK: 'P' } }), ...overrides }) as Entities[string];

  it.each([
    [{ Portfolio, Copy: { ...Price, type: 'PORTFOLIO' } }, "entity type 'PORTFOLIO' appears more than once"],
    [{ Bad: plain({ type: 'DB_METADATA' }) }, "'DB_METADATA' is a reserved entity type"],
    [{ Bad: plain({ key: { PK: 'DB_METADATA', SK: 'X' } }) }, "'DB_METADATA' is a reserved partition key (in PLAIN)"],
    [{ Bad: plain({ key: { PK: 'DB_MIGRATE', SK: 'X' } }) }, "'DB_MIGRATE' is a reserved partition key (in PLAIN)"],
    [
      { Bad: plain({ indexes: { GSI1: { PK: 'DB_MIGRATE', SK: 'X', sparse: false } } }) },
      "'DB_MIGRATE' is a reserved partition key (in PLAIN)",
    ],
  ])('are rejected before anything is written (%#)', async (bad: Entities, message) => {
    await sync({ entities });
    const before = await readMetadata();
    await expect(sync({ entities: bad })).rejects.toThrow(`syncMetadata: ${message}`);
    expect(await readMetadata()).toEqual(before);
  });
});
