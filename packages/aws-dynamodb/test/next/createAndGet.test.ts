import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as current from '../../src/index.js';
import { createDynamoClient, type DynamoClient } from '../../src/next/index.js';
import { type Actor, getActor, TEST_ACTOR } from '../fixtures';
import { entities } from './fixtures';

const endpoint = process.env.DYNAMODB_TEST_ENDPOINT!;
const tableName = process.env.DYNAMODB_TEST_TABLE!;

const NOW = '2026-04-25T12:00:00.000Z';

const makeClient = (at = endpoint) =>
  new DynamoDBClient({
    endpoint: at,
    region: 'local',
    credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
    maxAttempts: 1,
  });

let rawClient: DynamoDBClient;
let db: DynamoClient<typeof entities, Actor>;

beforeAll(() => {
  rawClient = makeClient();
  db = createDynamoClient({ tableName, entities, client: rawClient, getActor });
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW));
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(() => {
  rawClient.destroy();
});

describe('create and get', () => {
  it('gets a created item by its key attributes', async () => {
    const created = await db.Membership.create({ groupId: 'g1', userId: 'u1', role: 'owner' });
    expect(created).toMatchObject({ groupId: 'g1', userId: 'u1', role: 'owner' });
    expect(await db.Membership.get({ groupId: 'g1', userId: 'u1' })).toEqual(created);
  });

  it('builds the table and index keys, and stamps type and audit fields', async () => {
    await db.Membership.create({ groupId: 'g2', userId: 'u2', role: 'member', note: 'hi' });
    expect(await db.Membership.get({ groupId: 'g2', userId: 'u2' })).toEqual({
      PK: 'NEXT_GROUP#g2',
      SK: 'MEMBER#u2',
      GSI1PK: 'NEXT_USER_GROUPS#u2',
      GSI1SK: 'GROUP#g2',
      type: 'NEXT_MEMBERSHIP',
      groupId: 'g2',
      userId: 'u2',
      role: 'member',
      note: 'hi',
      createdAt: NOW,
      createdBy: TEST_ACTOR,
      modifiedAt: NOW,
      modifiedBy: TEST_ACTOR,
    });
  });

  const valuation = {
    portfolioId: 'p1',
    year: 2026,
    final: false,
    holdings: [{ symbol: 'VAS', units: 3 }],
  };

  it('leaves out a sparse index whose attributes are absent, and audit fields when off', async () => {
    await db.Valuation.create(valuation);
    expect(await db.Valuation.get({ portfolioId: 'p1', year: 2026 })).toEqual({
      ...valuation,
      PK: 'NEXT_PORTFOLIO#p1',
      SK: 'YEAR#2026',
      type: 'NEXT_VALUATION',
    });
  });

  it('writes a sparse index whose attributes are present', async () => {
    const created = await db.Valuation.create({ ...valuation, year: 2025, archivedAt: '2026-01-01' });
    expect(created).toMatchObject({ GSI1PK: 'NEXT_ARCHIVE', GSI1SK: '2026-01-01#p1' });
  });

  it('stores the same item as the current client does for an equivalent entity', async () => {
    const attrs = { groupId: 'g3', userId: 'u3', role: 'member' as const };
    const created = await db.Membership.create(attrs);

    const membership = current.defineEntity<typeof attrs>()('NEXT_MEMBERSHIP', {
      keys: { PK: 'SAME_GROUP#{groupId}', SK: 'MEMBER#{userId}' },
      indexes: { GSI1: { PK: 'NEXT_USER_GROUPS#{userId}', SK: 'GROUP#{groupId}' } },
    });
    const currentDb = current.createDynamoClient({
      tableName,
      entities: { membership },
      client: rawClient,
      getActor,
    });
    const key = { PK: 'SAME_GROUP#g3', SK: 'MEMBER#u3' } as const;
    await currentDb.membership.put({
      ...key,
      GSI1PK: 'NEXT_USER_GROUPS#u3',
      GSI1SK: 'GROUP#g3',
      ...attrs,
    });
    expect({ ...created, PK: key.PK }).toEqual(await currentDb.membership.get(key));
  });

  it('rejects creating an item that already exists, and leaves it unchanged', async () => {
    const created = await db.Membership.create({ groupId: 'g4', userId: 'u4', role: 'owner' });
    await expect(
      db.Membership.create({ groupId: 'g4', userId: 'u4', role: 'member' }),
    ).rejects.toMatchObject({ name: 'ConditionalCheckFailedException' });
    expect(await db.Membership.get({ groupId: 'g4', userId: 'u4' })).toEqual(created);
  });

  it('gets undefined for an item that does not exist', async () => {
    expect(await db.Membership.get({ groupId: 'g1', userId: 'nobody' })).toBeUndefined();
  });

  describe('a missing or empty key attribute', () => {
    // Nothing listens here, so reaching the network would fail with a different error.
    const offline = () =>
      createDynamoClient({
        tableName,
        entities,
        client: makeClient('http://127.0.0.1:1'),
        getActor,
      });

    it('stops a get', async () => {
      await expect(offline().Membership.get({ groupId: 'g', userId: '' })).rejects.toThrow(
        'NEXT_MEMBERSHIP: key attribute "userId" is missing or empty',
      );
      await expect(offline().Membership.get({ groupId: 'g' } as never)).rejects.toThrow('"userId"');
    });

    it('stops a create, whether the table key or an index needs it', async () => {
      await expect(
        offline().Membership.create({ userId: 'u', role: 'owner' } as never),
      ).rejects.toThrow('"groupId"');
      await expect(offline().Valuation.create({ ...valuation, archivedAt: '' })).rejects.toThrow(
        '"archivedAt"',
      );
    });

    it('allows zero and false', async () => {
      const created = await db.Valuation.create({ ...valuation, year: 0 });
      expect(created).toMatchObject({ SK: 'YEAR#0', year: 0 });
    });
  });

  it('ignores undeclared and library-managed attributes, so a stored row can be created again', async () => {
    const stored = await db.Membership.create({ groupId: 'g5', userId: 'u5', role: 'owner' });
    const extra = { ...stored, groupId: 'g6', createdAt: 'then', legacy: true };
    expect(await db.Membership.create(extra)).toEqual({
      ...stored,
      PK: 'NEXT_GROUP#g6',
      GSI1SK: 'GROUP#g6',
      groupId: 'g6',
    });
  });

  it('reads consistently when asked', async () => {
    const reads: unknown[] = [];
    const client = makeClient();
    client.middlewareStack.add(
      (next) => (args) => {
        reads.push((args.input as { ConsistentRead?: boolean }).ConsistentRead);
        return next(args);
      },
      { step: 'initialize' },
    );
    const spied = createDynamoClient({ tableName, entities, client, getActor });
    await spied.Membership.get({ groupId: 'g1', userId: 'u1' });
    await spied.Membership.get({ groupId: 'g1', userId: 'u1' }, { consistent: true });
    expect(reads).toEqual([undefined, true]);
  });
});
