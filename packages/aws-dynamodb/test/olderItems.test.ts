import type { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDynamoClient, defineEntity, type DynamoClient } from '../src/index.js';
import { type Actor, getActor } from './fixtures';
import { makeClient, tableName } from './client';

const string = { type: 'string' } as const;

const entities = {
  Maxim: defineEntity('OLD_MAXIM', {
    attributes: { maximId: string, text: string },
    key: { PK: 'OLD_MAXIM', SK: 'MAXIM#{maximId}' },
    queries: { all: { index: 'key' } },
    audit: false,
  }),
  Listing: defineEntity('OLD_LISTING', {
    attributes: {
      kind: { type: { oneOf: ['LISTING', 'ETP'] } },
      symbol: string,
      name: { ...string, optional: true },
    },
    key: { PK: 'OLD_LISTING', SK: '{kind}#{symbol}' },
    indexes: { GSI1: { PK: 'OLD_SYMBOL#{symbol}', SK: 'LISTING' } },
    queries: { withSymbol: { index: 'GSI1' } },
  }),
  Valuation: defineEntity('OLD_VALUATION', {
    attributes: {
      portfolioId: string,
      year: { type: 'number' },
      final: { type: 'boolean' },
      total: { type: 'number' },
    },
    key: { PK: 'OLD_PORTFOLIO#{portfolioId}', SK: 'YEAR#{year}#{final}' },
    audit: false,
  }),
  Reading: defineEntity('OLD_READING', {
    attributes: {
      year: { type: 'number' },
      sensorId: string,
      a: string,
      b: string,
      count: { type: 'number' },
      value: { type: 'number' },
    },
    key: { PK: 'OLD_READINGS', SK: '{year}-{sensorId}/{a}/{b}/{count}' },
    queries: { all: { index: 'key' } },
    audit: false,
  }),
  Account: defineEntity('OLD_ACCOUNT', {
    attributes: {
      userId: string,
      provider: string,
      accountId: string,
      note: { ...string, optional: true },
    },
    key: { PK: 'OLD_USER#{userId}', SK: 'ACCOUNT#{provider}#{accountId}' },
    queries: { forUser: { index: 'key' } },
    audit: false,
  }),
  // Shares the account's partition.
  Profile: defineEntity('OLD_PROFILE', {
    attributes: { userId: string, section: string },
    key: { PK: 'OLD_USER#{userId}', SK: '{section}' },
    queries: { everything: { index: 'key' } },
    audit: false,
  }),
};

let rawClient: DynamoDBClient;
let doc: DynamoDBDocumentClient;
let db: DynamoClient<typeof entities, Actor>;

beforeAll(() => {
  rawClient = makeClient();
  doc = DynamoDBDocumentClient.from(rawClient);
  db = createDynamoClient({ tableName, entities, client: rawClient, getActor });
});

afterAll(() => {
  rawClient.destroy();
});

type StoredItem = { PK: string; SK: string; type: string; [attribute: string]: unknown };

/** Stores an item as 0.4.0 did, which let an entity keep some of its key attributes only in its keys. */
const store = async (Item: StoredItem) => {
  await doc.send(new PutCommand({ TableName: tableName, Item }));
  return Item;
};

const readStored = async (Key: { PK: string; SK: string }) =>
  (await doc.send(new GetCommand({ TableName: tableName, Key }))).Item;

describe('an item stored without its key attributes', () => {
  it('has them filled in by get and by queries in both forms, without being written to', async () => {
    const key = { PK: 'OLD_MAXIM', SK: 'MAXIM#m1' };
    const stored = await store({ ...key, type: 'OLD_MAXIM', text: 'Buy low' });

    const row = { ...stored, maximId: 'm1' };
    expect(await db.Maxim.get({ maximId: 'm1' })).toEqual(row);
    expect(await db.Maxim.all()).toEqual([row]);
    expect((await db.Maxim.all.page({}, { limit: 1 })).items).toEqual([row]);
    expect(await readStored(key)).toEqual(stored);
  });

  it('has them filled in by update, upsert and delete', async () => {
    const maximId = 'm2';
    await store({ type: 'OLD_MAXIM', PK: 'OLD_MAXIM', SK: 'MAXIM#m2', text: 'Sell high' });
    expect(await db.Maxim.update({ maximId }, { text: 'Hold' })).toMatchObject({ maximId, text: 'Hold' });
    expect(await db.Maxim.delete({ maximId })).toMatchObject({ maximId, text: 'Hold' });
    expect(await db.Maxim.get({ maximId })).toBeUndefined();

    await store({ type: 'OLD_MAXIM', PK: 'OLD_MAXIM', SK: 'MAXIM#m3', text: 'Sell high' });
    await db.Maxim.upsert({ maximId: 'm3', text: 'Wait' });
    expect(await readStored({ PK: 'OLD_MAXIM', SK: 'MAXIM#m3' })).toMatchObject({ maximId: 'm3' });
  });

  it('works with a union key, which is now a oneOf attribute, on the table and an index', async () => {
    const stored = await store({
      type: 'OLD_LISTING',
      createdAt: '2026-01-05T00:00:00.000Z',
      createdBy: { id: 'someone' },
      modifiedAt: '2026-01-05T00:00:00.000Z',
      modifiedBy: { id: 'someone' },
      PK: 'OLD_LISTING',
      SK: 'ETP#VAS',
      GSI1PK: 'OLD_SYMBOL#VAS',
      GSI1SK: 'LISTING',
      symbol: 'VAS',
    });
    const key = { kind: 'ETP', symbol: 'VAS' } as const;
    expect(await db.Listing.get(key)).toEqual({ ...stored, kind: 'ETP' });
    expect(await db.Listing.withSymbol({ symbol: 'VAS' })).toEqual([{ ...stored, kind: 'ETP' }]);
    expect(await db.Listing.update(key, { name: 'Vanguard' })).toEqual({
      ...stored,
      kind: 'ETP',
      name: 'Vanguard',
      modifiedAt: expect.not.stringContaining('2026-01-05'),
      modifiedBy: getActor(),
    });
    const [read] = await db.Listing.withSymbol({ symbol: 'VAS' });
    expect(await db.Listing.upsert(read!)).toMatchObject({ kind: 'ETP', GSI1PK: 'OLD_SYMBOL#VAS' });
    expect(await db.Listing.delete(read!)).toMatchObject(key);
  });

  it('gets numbers and booleans back as their own types', async () => {
    await store({ type: 'OLD_VALUATION', PK: 'OLD_PORTFOLIO#p1', SK: 'YEAR#2026#false', total: 5 });
    const key = { portfolioId: 'p1', year: 2026, final: false };
    expect(await db.Valuation.get(key)).toMatchObject({ ...key, total: 5 });
  });

  it('leaves a number unset if the key would not be rebuilt the same', async () => {
    const [PK, SK] = ['OLD_PORTFOLIO#p2', 'YEAR#02026#true'];
    await store({ type: 'OLD_VALUATION', PK, SK, total: 5 });
    // Only a caller past the types can ask for this key.
    const row = await db.Valuation.get({ portfolioId: 'p2', year: '02026' as never, final: true });
    expect(row).toMatchObject({ portfolioId: 'p2', total: 5 });
    expect(row).not.toHaveProperty('year');
  });
});

describe('a key with awkward text', () => {
  const PK = 'OLD_READINGS';

  it('is split where a number has to end', async () => {
    await store({ type: 'OLD_READING', PK, SK: '2026-550e8400-e29b/x/y/-3', value: 1 });
    const key = { year: 2026, sensorId: '550e8400-e29b', a: 'x', b: 'y', count: -3 };
    expect(await db.Reading.get(key)).toMatchObject(key);
  });

  it('is read quickly, even if it is all separators and fits no split', async () => {
    const SK = `2026-${'/'.repeat(1000)}x`;
    await store({ type: 'OLD_READING', PK, SK, value: 2 });
    const start = performance.now();
    const rows = await db.Reading.all();
    expect(performance.now() - start).toBeLessThan(200);
    const row = rows.find(({ value }) => value === 2);
    expect(row).toEqual({ PK, SK, type: 'OLD_READING', value: 2 });
  });
});

describe('a stored attribute', () => {
  it('wins over the key', async () => {
    const key = { PK: 'OLD_USER#a1', SK: 'ACCOUNT#google#123' };
    await store({ type: 'OLD_ACCOUNT', ...key, provider: 'other' });
    const row = await db.Account.get({ userId: 'a1', provider: 'google', accountId: '123' });
    // The rest still come from the key.
    expect(row).toMatchObject({ userId: 'a1', provider: 'other', accountId: '123' });
  });
});

describe('a key that can be split more than one way', () => {
  const key = { userId: 'a2', provider: 'x#y', accountId: 'z' };

  it('leaves its attributes unset, but not those of the other key', async () => {
    const stored = await store({ type: 'OLD_ACCOUNT', PK: 'OLD_USER#a2', SK: 'ACCOUNT#x#y#z' });
    expect(await db.Account.get(key)).toEqual({ ...stored, userId: 'a2' });
    expect(await db.Account.forUser({ userId: 'a2' })).toEqual([{ ...stored, userId: 'a2' }]);
  });

  it('is split by the attributes that are stored, if they leave only one way', async () => {
    await store({ type: 'OLD_ACCOUNT', PK: 'OLD_USER#a4', SK: 'ACCOUNT#x#y#z', provider: 'x#y' });
    expect(await db.Account.get({ ...key, userId: 'a4' })).toMatchObject({ ...key, userId: 'a4' });
  });
});

describe('an item of another entity type in the same partition', () => {
  it('is returned by a query as it is stored', async () => {
    const stored = await store({ type: 'OLD_ACCOUNT', PK: 'OLD_USER#a3', SK: 'ACCOUNT#google#1' });
    expect(await db.Profile.everything({ userId: 'a3' })).toEqual([stored]);
  });

  it('counts towards a limit', async () => {
    const stored = await store({ type: 'OLD_ACCOUNT', PK: 'OLD_USER#a5', SK: 'ACCOUNT#google#1' });
    await db.Profile.create({ userId: 'a5', section: 'PROFILE' });
    expect(await db.Profile.everything({ userId: 'a5' }, { limit: 1 })).toEqual([stored]);
  });
});

describe('an item whose key holds a formatted value', () => {
  // 0.4.0 let USER#ann@… hold a lowercased copy of an attribute, as the upgrade notes describe.
  it('is found by an attribute of its own for that value', async () => {
    const user = defineEntity('OLD_EMAIL', {
      attributes: { emailKey: string, email: string },
      key: { PK: 'OLD_EMAIL#{emailKey}', SK: 'USER' },
      audit: false,
    });
    const emails = createDynamoClient({ tableName, entities: { user }, client: rawClient, getActor });
    const stored = await store({ type: 'OLD_EMAIL', PK: 'OLD_EMAIL#ann@x.com', SK: 'USER', email: 'Ann@x.com' });
    const row = { ...stored, emailKey: 'ann@x.com' };
    expect(await emails.user.get({ emailKey: 'ann@x.com' })).toEqual(row);
    await expect(emails.user.create({ emailKey: 'ann@x.com', email: 'x' })).rejects.toThrow();
  });
});
