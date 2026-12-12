import { readFileSync } from 'node:fs';
import {
  CreateTableCommand,
  DeleteTableCommand,
  DynamoDBClient,
} from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { defineEntity, syncMetadata } from '../src';

const endpoint = process.env.DYNAMODB_TEST_ENDPOINT!;
// A table of our own, so other suites sharing DynamoDB Local can't disturb the
// DB_METADATA partition (and we can't disturb theirs).
const tableName = `sync-metadata-${Math.random().toString(36).slice(2, 10)}`;

const packageVersion = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
).version as string;

const actor = { id: 'deployer' };
const getActor = () => actor;

type PortfolioAttrs = { userId: string; portfolioId: string; name: string };

// Sparse index, shares GSI1 with PROFILE.
const portfolioEntity = defineEntity<PortfolioAttrs>()('PORTFOLIO', {
  keys: { PK: 'USER#{userId}', SK: 'PORTFOLIO#{portfolioId}' },
  indexes: { GSI1: { PK: 'PORTFOLIOS', SK: 'PORTFOLIO#{portfolioId}', sparse: true } },
  description: 'A user-owned portfolio of transactions',
});

type PriceAttrs = { code: string; day: number; close: number };

// Array template, numeric placeholder, audit off, the only GSI2 user.
const priceEntity = defineEntity<PriceAttrs>()('PRICE', {
  keys: { PK: ['LISTING#{code}', 'ETP#{code}'], SK: 'DAY#{day:number}' },
  indexes: { GSI2: { PK: 'PRICES', SK: 'DAY#{day:number}' } },
  audit: false,
});

type ProfileAttrs = { userId: string };

// Constant SK template, non-sparse index.
const profileEntity = defineEntity<ProfileAttrs>()('PROFILE', {
  keys: { PK: 'USER#{userId}', SK: 'PROFILE' },
  indexes: { GSI1: { PK: 'PROFILES', SK: 'USER#{userId}' } },
});

const entities = { portfolio: portfolioEntity, price: priceEntity, profile: profileEntity };

let rawClient: DynamoDBClient;
let doc: DynamoDBDocumentClient;

const readMetadata = async () => {
  const { Items } = await doc.send(
    new QueryCommand({
      TableName: tableName,
      KeyConditionExpression: 'PK = :pk',
      ExpressionAttributeValues: { ':pk': 'DB_METADATA' },
    }),
  );
  return Object.fromEntries((Items ?? []).map((item) => [item.SK as string, item]));
};

beforeAll(async () => {
  rawClient = new DynamoDBClient({
    endpoint,
    region: 'local',
    credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
  });
  doc = DynamoDBDocumentClient.from(rawClient);
  await rawClient.send(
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
  await rawClient.send(new DeleteTableCommand({ TableName: tableName }));
  rawClient.destroy();
});

beforeEach(async () => {
  // Start every test from an empty registry.
  await syncMetadata({ tableName, entities: {}, client: rawClient, getActor });
});

describe('syncMetadata', () => {
  it('writes a TABLE item describing the table', async () => {
    const before = new Date().toISOString();
    await syncMetadata({ tableName, entities, client: rawClient, getActor });
    const after = new Date().toISOString();

    const { TABLE } = await readMetadata();
    expect(TABLE).toMatchObject({
      PK: 'DB_METADATA',
      SK: 'TABLE',
      type: 'DB_METADATA',
      tableName,
      indexes: ['GSI1', 'GSI2'],
      entityTypes: ['PORTFOLIO', 'PRICE', 'PROFILE'],
      libraryVersion: packageVersion,
      syncedBy: { id: 'deployer' },
    });
    expect(TABLE!.syncedAt >= before && TABLE!.syncedAt <= after).toBe(true);
  });

  it('writes an ENTITY item per entity with its templates as written', async () => {
    await syncMetadata({ tableName, entities, client: rawClient, getActor });

    const metadata = await readMetadata();
    expect(metadata['ENTITY#PORTFOLIO']).toEqual({
      PK: 'DB_METADATA',
      SK: 'ENTITY#PORTFOLIO',
      type: 'DB_METADATA',
      entityType: 'PORTFOLIO',
      clientKey: 'portfolio',
      keys: { PK: 'USER#{userId}', SK: 'PORTFOLIO#{portfolioId}' },
      indexes: { GSI1: { PK: 'PORTFOLIOS', SK: 'PORTFOLIO#{portfolioId}', sparse: true } },
      audit: true,
      description: 'A user-owned portfolio of transactions',
    });
    expect(metadata['ENTITY#PRICE']).toEqual({
      PK: 'DB_METADATA',
      SK: 'ENTITY#PRICE',
      type: 'DB_METADATA',
      entityType: 'PRICE',
      clientKey: 'price',
      keys: { PK: ['LISTING#{code}', 'ETP#{code}'], SK: 'DAY#{day:number}' },
      indexes: { GSI2: { PK: 'PRICES', SK: 'DAY#{day:number}', sparse: false } },
      audit: false,
    });
    expect(metadata['ENTITY#PROFILE']).toMatchObject({
      keys: { PK: 'USER#{userId}', SK: 'PROFILE' },
      indexes: { GSI1: { PK: 'PROFILES', SK: 'USER#{userId}', sparse: false } },
      audit: true,
    });
  });

  it('writes an INDEX item per GSI in use, listing every entity on it', async () => {
    await syncMetadata({ tableName, entities, client: rawClient, getActor });

    const metadata = await readMetadata();
    expect(metadata['INDEX#GSI1']).toEqual({
      PK: 'DB_METADATA',
      SK: 'INDEX#GSI1',
      type: 'DB_METADATA',
      keySchema: [
        { AttributeName: 'GSI1PK', KeyType: 'HASH' },
        { AttributeName: 'GSI1SK', KeyType: 'RANGE' },
      ],
      usedBy: [
        { entityType: 'PORTFOLIO', PK: 'PORTFOLIOS', SK: 'PORTFOLIO#{portfolioId}', sparse: true },
        { entityType: 'PROFILE', PK: 'PROFILES', SK: 'USER#{userId}', sparse: false },
      ],
    });
    expect(metadata['INDEX#GSI2']).toEqual({
      PK: 'DB_METADATA',
      SK: 'INDEX#GSI2',
      type: 'DB_METADATA',
      keySchema: [
        { AttributeName: 'GSI2PK', KeyType: 'HASH' },
        { AttributeName: 'GSI2SK', KeyType: 'RANGE' },
      ],
      usedBy: [{ entityType: 'PRICE', PK: 'PRICES', SK: 'DAY#{day:number}', sparse: false }],
    });
  });

  it('removes metadata for an entity dropped from the map, and its unused index', async () => {
    await syncMetadata({ tableName, entities, client: rawClient, getActor });
    const { price: _price, profile: _profile, ...remaining } = entities;
    await syncMetadata({ tableName, entities: remaining, client: rawClient, getActor });

    const metadata = await readMetadata();
    expect(Object.keys(metadata).sort()).toEqual(['ENTITY#PORTFOLIO', 'INDEX#GSI1', 'TABLE']);
    expect(metadata.TABLE).toMatchObject({ indexes: ['GSI1'], entityTypes: ['PORTFOLIO'] });
    expect(metadata['INDEX#GSI1']!.usedBy).toEqual([
      { entityType: 'PORTFOLIO', PK: 'PORTFOLIOS', SK: 'PORTFOLIO#{portfolioId}', sparse: true },
    ]);
  });

  it('is idempotent', async () => {
    await syncMetadata({ tableName, entities, client: rawClient, getActor });
    const first = await readMetadata();
    await syncMetadata({ tableName, entities, client: rawClient, getActor });
    const second = await readMetadata();

    const withoutSyncedAt = (items: typeof first) =>
      Object.fromEntries(
        Object.entries(items).map(([sk, { syncedAt: _syncedAt, ...rest }]) => [sk, rest]),
      );
    expect(Object.keys(second)).toHaveLength(6);
    expect(withoutSyncedAt(second)).toEqual(withoutSyncedAt(first));
  });

  it('never touches items in other partitions', async () => {
    const appItem = { PK: 'USER#u1', SK: 'ENTITY#GONE', type: 'USER', name: 'Alice' };
    await doc.send(new PutCommand({ TableName: tableName, Item: appItem }));

    await syncMetadata({ tableName, entities, client: rawClient, getActor });
    await syncMetadata({ tableName, entities: {}, client: rawClient, getActor });

    const { Item } = await doc.send(
      new GetCommand({ TableName: tableName, Key: { PK: 'USER#u1', SK: 'ENTITY#GONE' } }),
    );
    expect(Item).toEqual(appItem);
  });

  it('rejects two entities with the same type, writing nothing', async () => {
    const clash = defineEntity<ProfileAttrs>()('PORTFOLIO', {
      keys: { PK: 'OTHER#{userId}', SK: 'OTHER' },
    });
    const before = await readMetadata();
    await expect(
      syncMetadata({
        tableName,
        entities: { ...entities, clash },
        client: rawClient,
        getActor,
      }),
    ).rejects.toThrow(/PORTFOLIO/);
    expect(await readMetadata()).toEqual(before);
  });

  it('rejects an entity defined with the old type-parameter form', async () => {
    const legacy = defineEntity<'LEGACY', { PK: string; SK: string }>('LEGACY');
    await expect(
      syncMetadata({
        tableName,
        // @ts-expect-error old-form definitions carry no key templates
        entities: { legacy },
        client: rawClient,
        getActor,
      }),
    ).rejects.toThrow(/LEGACY/);
  });
});
