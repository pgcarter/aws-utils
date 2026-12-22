import { type DynamoDBClient, TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  conditionFailureIndexes,
  createDynamoClient,
  type DynamoClient,
  isConditionFailure,
} from '../../src/next/index.js';
import { type Actor, TEST_ACTOR } from '../fixtures';
import { makeClient, makeDb, makeFailingDb, offline, tableName } from './client';
import { entities } from './fixtures';

let rawClient: DynamoDBClient;
let db: DynamoClient<typeof entities, Actor>;

beforeAll(() => {
  rawClient = makeClient();
  db = makeDb(rawClient);
});

afterAll(() => {
  rawClient.destroy();
});

const failureOf = (write: Promise<unknown>) =>
  write.then(
    () => undefined,
    (error: unknown) => error,
  );

describe('transact', () => {
  it('applies every kind of operation, across entity types', async () => {
    const member = { groupId: 't1', userId: 't1' };
    const deleted = await db.Membership.create({ groupId: 't1', userId: 'gone', role: 'member' });
    const task = await db.Task.create({ taskId: 't1', owner: 'ann', status: 'open', dueAt: '2026-05-01' });
    const checked = await db.Score.create({ boardId: 't1', points: 1 });

    const result = await db.transact((tx) => [
      tx.Membership.create({ ...member, role: 'owner' }),
      tx.SignIn.upsert({ userId: 't1', total: 0 }, { add: { failures: 2 } }),
      tx.Task.update(task, { status: 'done', owner: 'bo' }, { remove: ['dueAt'] }),
      tx.Membership.delete(deleted),
      tx.Score.check(checked),
    ]);

    expect(result).toBeUndefined();
    const audit = {
      createdAt: expect.any(String),
      createdBy: TEST_ACTOR,
      modifiedAt: expect.any(String),
      modifiedBy: TEST_ACTOR,
    };
    expect(await db.Membership.get(member)).toEqual({
      PK: 'NEXT_GROUP#t1',
      SK: 'MEMBER#t1',
      GSI1PK: 'NEXT_USER_GROUPS#t1',
      GSI1SK: 'GROUP#t1',
      type: 'NEXT_MEMBERSHIP',
      ...member,
      role: 'owner',
      ...audit,
    });
    expect(await db.SignIn.get({ userId: 't1' })).toEqual({
      PK: 'NEXT_SIGN_IN#t1',
      SK: 'SIGN_IN',
      type: 'NEXT_SIGN_IN',
      userId: 't1',
      total: 0,
      failures: 2,
      ...audit,
    });
    expect(await db.Task.get(task)).toEqual({
      PK: 'NEXT_TASK#t1',
      SK: 'TASK',
      GSI2PK: 'NEXT_OWNER#bo',
      GSI2SK: 'done#t1',
      type: 'NEXT_TASK',
      taskId: 't1',
      owner: 'bo',
      status: 'done',
      ...audit,
    });
    expect(await db.Membership.get(deleted)).toBeUndefined();
    expect(await db.Score.get(checked)).toEqual(checked);
  });

  it('applies nothing if any operation fails its condition, and says which did', async () => {
    const existing = await db.Membership.create({ groupId: 't2', userId: 'old', role: 'member' });
    const error = await failureOf(
      db.transact((tx) => [
        tx.Membership.create({ groupId: 't2', userId: 'new', role: 'member' }),
        tx.Membership.create({ groupId: 't2', userId: 'old', role: 'owner' }),
        tx.Score.upsert({ boardId: 't2', points: 1 }),
        tx.SignIn.update({ userId: 't2-missing' }, { total: 1 }),
      ]),
    );
    expect(error).toMatchObject({ name: 'TransactionCanceledException' });
    expect(isConditionFailure(error)).toBe(true);
    expect(conditionFailureIndexes(error)).toEqual([1, 3]);

    expect(await db.Membership.get({ groupId: 't2', userId: 'new' })).toBeUndefined();
    expect(await db.Membership.get(existing)).toEqual(existing);
    expect(await db.Score.get({ boardId: 't2' })).toBeUndefined();
  });

  it('check needs the item to exist, and its condition to pass', async () => {
    const score = await db.Score.create({ boardId: 't3', points: 5 });
    const failures = async (points: number, boardId = 't3') =>
      conditionFailureIndexes(
        await failureOf(
          db.transact((tx) => [
            tx.Score.upsert({ boardId: 't3-other', points: 1 }),
            tx.Score.check(
              { boardId },
              { where: { compare: [{ attribute: 'points', operator: 'gte', value: points, orAbsent: true }] } },
            ),
          ]),
        ),
      );
    expect(await failures(6)).toEqual([1]);
    expect(await failures(5, 't3-missing')).toEqual([1]);
    expect(await failures(5)).toEqual([]);
    expect(await db.Score.get(score)).toEqual(score);
    expect(await db.Score.get({ boardId: 't3-other' })).toMatchObject({ points: 1 });
  });

  it('rejects when the where of an upsert, update or delete fails', async () => {
    const row = await db.Score.create({ boardId: 't4', points: 5 });
    const where = { equals: { points: 4 } };
    const transactions = [
      () => db.transact((tx) => [tx.Score.upsert({ ...row, points: 9 }, { where })]),
      () => db.transact((tx) => [tx.Score.update(row, { points: 9 }, { where })]),
      () => db.transact((tx) => [tx.Score.delete(row, { where })]),
    ];
    for (const transact of transactions) {
      expect(conditionFailureIndexes(await failureOf(transact())), transact.toString()).toEqual([0]);
    }
    expect(await db.Score.get(row)).toEqual(row);
  });

  it('deletes a missing item without failing, unless its where needs one', async () => {
    const missing = { boardId: 't5-missing' };
    await db.transact((tx) => [
      tx.Score.delete(missing),
      tx.Score.upsert({ boardId: 't5', points: 1 }),
    ]);
    expect(await db.Score.get({ boardId: 't5' })).toMatchObject({ points: 1 });

    await db.transact((tx) => [tx.Score.delete(missing, { where: { absent: 'points' } })]);
    const error = await failureOf(
      db.transact((tx) => [tx.Score.delete(missing, { where: { equals: { points: 1 } } })]),
    );
    expect(conditionFailureIndexes(error)).toEqual([0]);
  });

  it('refuses an item of another entity type, in every operation', async () => {
    const key = { groupId: 't6', userId: 't6' };
    const created = await db.Membership.create({ ...key, role: 'member' });
    const transactions = [
      () => db.transact((tx) => [tx.Lookalike.upsert({ ...key, note: 'x' })]),
      () => db.transact((tx) => [tx.Lookalike.update(key, { note: 'x' })]),
      () => db.transact((tx) => [tx.Lookalike.delete(key)]),
      () => db.transact((tx) => [tx.Lookalike.check(key)]),
    ];
    for (const transact of transactions) {
      expect(conditionFailureIndexes(await failureOf(transact())), transact.toString()).toEqual([0]);
    }
    expect(await db.Membership.get(key)).toEqual(created);
  });

  it('treats an update with nothing to write as a check', async () => {
    const row = await db.Score.create({ boardId: 't7', points: 5 });
    await db.transact((tx) => [tx.Score.update(row, {})]);
    expect(await db.Score.get(row)).toEqual(row);
    const error = await failureOf(
      db.transact((tx) => [tx.Score.update({ boardId: 't7-missing' }, {})]),
    );
    expect(conditionFailureIndexes(error)).toEqual([0]);
  });

  it('does nothing, and sends nothing, when there are no operations', async () => {
    await expect(offline.transact(() => [])).resolves.toBeUndefined();
  });

  it('refuses what a single write would, before sending anything', async () => {
    await expect(
      offline.transact((tx) => [
        tx.Score.upsert({ boardId: 't', points: 1 }),
        tx.Task.update({ taskId: 't' }, { owner: 'bo' }),
      ]),
    ).rejects.toThrow('writing "owner" also needs "status"');
    await expect(
      offline.transact((tx) => [tx.Score.check({ boardId: '' })]),
    ).rejects.toThrow('key attribute "boardId" is missing or empty');
  });

  it('asks for the actor once, and only if an entity is audited', async () => {
    const getActor = vi.fn(async () => TEST_ACTOR);
    const audited = createDynamoClient({ tableName, entities, client: rawClient, getActor });
    await audited.transact((tx) => [tx.Score.upsert({ boardId: 't8', points: 1 })]);
    expect(getActor).not.toHaveBeenCalled();
    await audited.transact((tx) => [
      tx.SignIn.create({ userId: 't8-a', total: 0 }),
      tx.SignIn.create({ userId: 't8-b', total: 0 }),
    ]);
    expect(getActor).toHaveBeenCalledTimes(1);
    const [a, b] = [await db.SignIn.get({ userId: 't8-a' }), await db.SignIn.get({ userId: 't8-b' })];
    expect(a!.createdAt).toBe(b!.createdAt);
  });
});

describe('transaction conflicts', () => {
  const cancelled = (...codes: string[]) =>
    new TransactionCanceledException({
      message: 'cancelled',
      CancellationReasons: codes.map((Code) => ({ Code })),
      $metadata: {},
    });

  it('are retried, applying the transaction once', async () => {
    const score = await db.Score.create({ boardId: 'r1', points: 0 });
    const { db: failing, sent } = makeFailingDb(2, cancelled('None', 'TransactionConflict'));
    await failing.transact((tx) => [tx.Score.update(score, {}, { add: { points: 1 } })]);
    expect(sent.attempts).toBe(3);
    expect(await db.Score.get(score)).toMatchObject({ points: 1 });
  });

  it('reject after five attempts, and are not a condition failure', async () => {
    const { db: failing, sent } = makeFailingDb(9, cancelled('TransactionConflict'));
    const error = await failureOf(failing.transact((tx) => [tx.Score.delete({ boardId: 'r2' })]));
    expect(error).toMatchObject({ name: 'TransactionCanceledException' });
    expect(isConditionFailure(error)).toBe(false);
    expect(conditionFailureIndexes(error)).toEqual([]);
    expect(sent.attempts).toBe(5);
  });

  it('are not retried if a condition also failed', async () => {
    const { db: failing, sent } = makeFailingDb(
      9,
      cancelled('TransactionConflict', 'ConditionalCheckFailed'),
    );
    const error = await failureOf(failing.transact((tx) => [tx.Score.delete({ boardId: 'r3' })]));
    expect(conditionFailureIndexes(error)).toEqual([1]);
    expect(sent.attempts).toBe(1);
  });
});

describe('conditionFailureIndexes', () => {
  it('is empty for anything but a transaction', async () => {
    const single = await failureOf(db.Score.update({ boardId: 'i1-missing' }, { points: 1 }));
    expect(isConditionFailure(single)).toBe(true);
    expect(conditionFailureIndexes(single)).toEqual([]);
    expect(conditionFailureIndexes(undefined)).toEqual([]);
  });
});

async function _transactionsAreStrictlyTyped(client: DynamoClient<typeof entities, Actor>) {
  const key = { groupId: 'g', userId: 'u' };
  await client.transact((tx) => {
    const operations = [tx.Membership.create({ ...key, role: 'owner' })];
    if (Math.random() > 0.5) operations.push(tx.Score.delete({ boardId: 'b' }));
    return operations;
  });
  await client.transact((tx) => [
    // @ts-expect-error - role is required
    tx.Membership.create(key),
    // @ts-expect-error - userId is part of the key
    tx.Membership.update(key, { userId: 'other' }),
    // @ts-expect-error - only optional attributes can be removed
    tx.Membership.update(key, {}, { remove: ['role'] }),
    // @ts-expect-error - locked is not a number
    tx.SignIn.upsert({ userId: 'u', total: 1 }, { add: { locked: 1 } }),
    // @ts-expect-error - total is a number
    tx.SignIn.check({ userId: 'u' }, { where: { equals: { total: '1' } } }),
    // @ts-expect-error - not an attribute
    tx.SignIn.delete({ userId: 'u' }, { where: { absent: 'nope' } }),
  ]);
  // @ts-expect-error - a write of its own isn't part of the transaction
  await client.transact(() => [client.Membership.create({ ...key, role: 'owner' })]);
  // @ts-expect-error - transactions can't read
  await client.transact((tx) => [tx.Membership.get(key)]);
  // @ts-expect-error - check is only for transactions
  await client.Membership.check(key);
}
void _transactionsAreStrictlyTyped;
