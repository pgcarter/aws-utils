import type { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DynamoClient } from '../src/index.js';
import { type Actor, type entities, TEST_ACTOR } from './fixtures';
import { makeClient, makeDb, offline, tableName } from './client';

const CREATED = '2026-04-25T12:00:00.000Z';
const LATER = '2026-04-26T12:00:00.000Z';

let rawClient: DynamoDBClient;
let db: DynamoClient<typeof entities, Actor>;

beforeAll(() => {
  rawClient = makeClient();
  db = makeDb(rawClient);
});

afterAll(() => {
  rawClient.destroy();
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(CREATED));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('upsert', () => {
  it('creates a missing item, with its keys, type and audit fields', async () => {
    const saved = await db.Membership.upsert({ groupId: 'w1', userId: 'u1', role: 'owner' });
    expect(saved).toEqual({
      PK: 'GROUP#w1',
      SK: 'MEMBER#u1',
      GSI1PK: 'USER_GROUPS#u1',
      GSI1SK: 'GROUP#w1',
      type: 'MEMBERSHIP',
      groupId: 'w1',
      userId: 'u1',
      role: 'owner',
      createdAt: CREATED,
      createdBy: TEST_ACTOR,
      modifiedAt: CREATED,
      modifiedBy: TEST_ACTOR,
    });
    expect(await db.Membership.get({ groupId: 'w1', userId: 'u1' })).toEqual(saved);
  });

  it('merges into an existing item, leaving omitted attributes and creation details alone', async () => {
    const key = { groupId: 'w2', userId: 'u2' };
    const created = await db.Membership.create({ ...key, role: 'member', note: 'keep' });
    vi.setSystemTime(new Date(LATER));
    expect(await db.Membership.upsert({ ...key, role: 'owner' })).toEqual({
      ...created,
      role: 'owner',
      modifiedAt: LATER,
    });
  });

  it('takes back a row that was read, and removes an optional attribute', async () => {
    const created = await db.Membership.create({ groupId: 'w3', userId: 'u3', role: 'member', note: 'x' });
    const { note: _note, ...rest } = created;
    expect(await db.Membership.upsert({ ...created, role: 'owner' })).toEqual({ ...created, role: 'owner' });
    // `created` still has the note: removing an attribute wins over writing it.
    expect(await db.Membership.upsert(created, { remove: ['note', 'note'] })).toEqual(rest);
  });
});

describe('update', () => {
  it('patches and removes attributes, leaving the rest alone', async () => {
    const key = { groupId: 'w10', userId: 'u10' };
    const created = await db.Membership.create({ ...key, role: 'member', note: 'old' });
    const { note: _note, ...withoutNote } = created;

    vi.setSystemTime(new Date(LATER));
    const promoted = await db.Membership.update(key, { role: 'owner' }, { remove: ['note'] });
    expect(promoted).toEqual({ ...withoutNote, role: 'owner', modifiedAt: LATER });
    expect(await db.Membership.get(key)).toEqual(promoted);
  });

  it('removes attributes with an empty patch', async () => {
    const key = { groupId: 'w11', userId: 'u11' };
    await db.Membership.create({ ...key, role: 'member', note: 'old' });
    const updated = await db.Membership.update(key, {}, { remove: ['note'] });
    expect(updated).not.toHaveProperty('note');
    expect(updated).toMatchObject({ role: 'member', type: 'MEMBERSHIP' });
  });

  it('returns the item unchanged when there is nothing to write', async () => {
    const key = { portfolioId: 'w12', year: 2026 };
    const created = await db.Valuation.create({ ...key, final: false, holdings: [] });
    expect(await db.Valuation.update(key, { final: undefined })).toEqual(created);
  });

  it('rejects updating a missing item, and creates nothing', async () => {
    const key = { groupId: 'w13', userId: 'nobody' };
    await expect(db.Membership.update(key, { role: 'owner' })).rejects.toMatchObject({
      name: 'ConditionalCheckFailedException',
    });
    expect(await db.Membership.get(key)).toBeUndefined();
  });

  it('takes a row that was read as the key', async () => {
    const created = await db.Membership.create({ groupId: 'w14', userId: 'u14', role: 'member' });
    expect(await db.Membership.update(created, { role: 'owner' })).toEqual({ ...created, role: 'owner' });
  });

  it('rejects changing a key attribute, even past the types', async () => {
    await expect(
      offline.Membership.update({ groupId: 'w15', userId: 'u15' }, { userId: 'other' } as never),
    ).rejects.toThrow('MEMBERSHIP: key attribute "userId" can\'t be changed');
  });
});

describe('audit fields', () => {
  it('are all filled in by the first write to an item stored without them', async () => {
    const doc = DynamoDBDocumentClient.from(rawClient);
    const audit = { createdAt: LATER, createdBy: TEST_ACTOR, modifiedAt: LATER, modifiedBy: TEST_ACTOR };
    vi.setSystemTime(new Date(LATER));
    for (const write of ['update', 'upsert'] as const) {
      const attributes = { groupId: `w16-${write}`, userId: 'u16', role: 'member' as const };
      const Item = { PK: `GROUP#${attributes.groupId}`, SK: 'MEMBER#u16', type: 'MEMBERSHIP', ...attributes };
      await doc.send(new PutCommand({ TableName: tableName, Item }));
      const written =
        write === 'update'
          ? await db.Membership.update(attributes, { role: 'owner' })
          : await db.Membership.upsert({ ...attributes, role: 'owner' });
      expect(written).toMatchObject({ role: 'owner', ...audit });
    }
  });

  it('are never written if the entity has audit off', async () => {
    const key = { portfolioId: 'w17', year: 2026 };
    const item = { ...key, PK: 'PORTFOLIO#w17', SK: 'YEAR#2026', type: 'VALUATION', holdings: [] };
    expect(await db.Valuation.upsert({ ...key, final: false, holdings: [] })).toEqual({ ...item, final: false });
    expect(await db.Valuation.update(key, { final: true })).toEqual({ ...item, final: true });
  });
});

describe('index keys', () => {
  const task = { owner: 'ann', status: 'open' as const };

  it('moves an item within its indexes when an attribute they use changes', async () => {
    const created = await db.Task.create({ taskId: 't20', ...task, dueAt: '2026-05-01' });
    const done = await db.Task.update({ taskId: 't20' }, { owner: 'bo', status: 'done', dueAt: '2026-05-02' });
    expect(created).toMatchObject({
      GSI1PK: 'DUE#open',
      GSI1SK: '2026-05-01#t20',
      GSI2PK: 'OWNER#ann',
      GSI2SK: 'open#t20',
    });
    expect(done).toMatchObject({
      GSI1PK: 'DUE#done',
      GSI1SK: '2026-05-02#t20',
      GSI2PK: 'OWNER#bo',
      GSI2SK: 'done#t20',
    });
  });

  it('joins a sparse index, then leaves it, by an update', async () => {
    const created = await db.Task.create({ taskId: 't21', ...task });
    expect(created).not.toHaveProperty('GSI1PK');

    const key = { taskId: 't21' };
    const listed = await db.Task.update(key, { ...task, dueAt: '2026-05-01' });
    expect(listed).toMatchObject({ GSI1PK: 'DUE#open', GSI1SK: '2026-05-01#t21' });

    const unlisted = await db.Task.update(key, {}, { remove: ['dueAt'] });
    expect(unlisted).toEqual({ ...created, modifiedAt: expect.any(String) });
  });

  it('joins a sparse index, then leaves it, by an upsert', async () => {
    const created = await db.Task.upsert({ taskId: 't22', ...task }, { remove: ['dueAt'] });
    const listed = await db.Task.upsert({ ...created, dueAt: '2026-05-01' });
    expect(listed).toMatchObject({ GSI1PK: 'DUE#open', GSI1SK: '2026-05-01#t22' });
    expect(await db.Task.upsert({ taskId: 't22', ...task }, { remove: ['dueAt'] })).toEqual(created);
  });

  it('leaves a sparse index when a stored row is written back without the attribute', async () => {
    const listed = await db.Task.create({ taskId: 't25', ...task, dueAt: '2026-05-01' });
    const { dueAt: _dueAt, GSI1PK: _pk, GSI1SK: _sk, ...unlisted } = listed as typeof listed & {
      GSI1PK: string;
      GSI1SK: string;
    };
    expect(await db.Task.upsert(listed, { remove: ['dueAt'] })).toEqual(unlisted);
  });

  it('refuses null for an attribute an index needs, before sending it', async () => {
    await expect(
      offline.Task.update({ taskId: 't' }, { status: 'open', dueAt: null } as never),
    ).rejects.toThrow('key attribute "dueAt" is missing or empty');
    await expect(
      offline.Valuation.update({ portfolioId: 'p', year: 1 }, { archivedAt: null } as never),
    ).rejects.toThrow('key attribute "archivedAt" is missing or empty');
  });

  it('leaves index keys alone when no attribute they use is written', async () => {
    const created = await db.Task.create({ taskId: 't23', ...task, dueAt: '2026-05-01' });
    expect(await db.Task.update({ taskId: 't23' }, { note: 'hi' })).toEqual({ ...created, note: 'hi' });
  });

  it('upserts an item outside a sparse index that only its key attributes have in common', async () => {
    const attrs = { portfolioId: 'w24', year: 2026, final: false, holdings: [] };
    const listed = await db.Valuation.create({ ...attrs, archivedAt: '2026-01-01' });
    expect(await db.Valuation.upsert({ ...attrs, final: true })).toEqual({ ...listed, final: true });
    expect(await db.Valuation.upsert({ ...attrs, year: 2025 })).not.toHaveProperty('GSI1PK');
  });

  it('refuses an update without every attribute an index needs, before sending it', async () => {
    await expect(offline.Task.update({ taskId: 't' }, { dueAt: '2026-05-01' })).rejects.toThrow(
      /TASK: writing "dueAt" also needs "status", to rebuild the keys of GSI1$/,
    );
    await expect(offline.Task.update({ taskId: 't' }, { owner: 'bo' })).rejects.toThrow(
      'writing "owner" also needs "status", to rebuild the keys of GSI2',
    );
  });

  it('refuses it even if a stored row passed as the key has the attribute, as it may be stale', async () => {
    const stale = { taskId: 't', ...task };
    await expect(offline.Task.update(stale, { dueAt: '2026-05-01' })).rejects.toThrow('"status"');
  });

  it('refuses an upsert that may leave a sparse index out of date, before sending it', async () => {
    await expect(offline.Task.upsert({ taskId: 't', ...task })).rejects.toThrow(
      'writing "status" also needs "dueAt", to rebuild the keys of GSI1. If the item has no "dueAt", pass remove: ["dueAt"]',
    );
  });
});

describe('delete', () => {
  const key = { groupId: 'w30', userId: 'u30' };

  it('deletes an item and returns it', async () => {
    const created = await db.Membership.create({ ...key, role: 'member' });
    expect(await db.Membership.delete(key)).toEqual(created);
    expect(await db.Membership.get(key)).toBeUndefined();
  });

  it('resolves to undefined for a missing item, so it can be repeated', async () => {
    const created = await db.Membership.create({ ...key, groupId: 'w31', role: 'member' });
    expect(await db.Membership.delete(created)).toEqual(created);
    expect(await db.Membership.delete(created)).toBeUndefined();
  });
});

describe('an item of another entity type at the same key', () => {
  it('is refused by every write, with or without a condition, and left unchanged', async () => {
    const key = { groupId: 'w32', userId: 'u32' };
    const created = await db.Membership.create({ ...key, role: 'member' });
    const where = { absent: 'note' } as const;
    const writes = [
      () => db.Lookalike.upsert({ ...key, note: 'x' }),
      () => db.Lookalike.upsert({ ...key, note: 'x' }, { where }),
      () => db.Lookalike.update(key, { note: 'x' }),
      () => db.Lookalike.update(key, { note: 'x' }, { where }),
      () => db.Lookalike.delete(key),
      () => db.Lookalike.delete(key, { where }),
    ];
    for (const write of writes) {
      await expect(write(), write.toString()).rejects.toMatchObject({
        name: 'ConditionalCheckFailedException',
      });
    }
    expect(await db.Membership.get(key)).toEqual(created);
  });
});

async function _writesAreStrictlyTyped(client: DynamoClient<typeof entities, Actor>) {
  const key = { groupId: 'g', userId: 'u' };
  // @ts-expect-error - role is required
  void client.Membership.upsert(key);
  // @ts-expect-error - role is not optional, so it can't be removed
  void client.Membership.upsert({ ...key, role: 'owner' }, { remove: ['role'] });

  void client.Membership.update(key, { role: 'owner' }, { remove: ['note'] });
  // @ts-expect-error - 'admin' is not a role
  void client.Membership.update(key, { role: 'admin' });
  // @ts-expect-error - userId is part of the key
  void client.Membership.update(key, { userId: 'other' });
  // @ts-expect-error - userId is part of the key, even in an object with other attributes
  void client.Membership.update(key, { ...key, role: 'owner' });
  // @ts-expect-error - index keys are built by the client
  void client.Membership.update(key, { GSI1PK: 'x' });
  // @ts-expect-error - createdAt is stamped by the client
  void client.Membership.update(key, { createdAt: 'x' });
  // @ts-expect-error - only optional attributes can be removed
  void client.Membership.update(key, {}, { remove: ['role'] });

  // @ts-expect-error - may be undefined
  void (await client.Membership.delete(key)).role;
}
void _writesAreStrictlyTyped;
