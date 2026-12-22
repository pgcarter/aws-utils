import { type DynamoDBClient, TransactionConflictException } from '@aws-sdk/client-dynamodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type DynamoClient, isConditionFailure } from '../../src/next/index.js';
import type { Actor } from '../fixtures';
import { makeClient, makeDb, offline } from './client';
import type { entities } from './fixtures';

let rawClient: DynamoDBClient;
let db: DynamoClient<typeof entities, Actor>;

beforeAll(() => {
  rawClient = makeClient();
  db = makeDb(rawClient);
});

afterAll(() => {
  rawClient.destroy();
});

describe('where', () => {
  it('absent: writes only if the item has no such attribute', async () => {
    const key = { userId: 'c1' };
    await db.SignIn.create({ ...key, total: 0 });
    const where = { absent: 'version' } as const;
    expect(await db.SignIn.update(key, { version: 1 }, { where })).toMatchObject({ version: 1 });
    expect(await db.SignIn.update(key, { version: 2 }, { where })).toBeUndefined();
    expect(await db.SignIn.get(key)).toMatchObject({ version: 1 });
  });

  it('equals: writes only if every attribute has the given value', async () => {
    const key = { userId: 'c2' };
    await db.SignIn.create({ ...key, total: 5, locked: false });
    expect(
      await db.SignIn.update(key, { total: 6 }, { where: { equals: { total: 5, locked: true } } }),
    ).toBeUndefined();
    expect(
      await db.SignIn.update(key, { total: 6 }, { where: { equals: { total: 5, locked: false } } }),
    ).toMatchObject({ total: 6 });
  });

  it.each([
    { operator: 'eq', passes: [5] },
    { operator: 'ne', passes: [4, 6] },
    { operator: 'lt', passes: [6] },
    { operator: 'lte', passes: [5, 6] },
    { operator: 'gt', passes: [4] },
    { operator: 'gte', passes: [4, 5] },
  ] as const)('compare $operator: passes for a stored 5 against $passes', async ({ operator, passes }) => {
    const key = { userId: `c3-${operator}` };
    await db.SignIn.create({ ...key, total: 0, version: 5 });
    const passed = [];
    for (const value of [4, 5, 6]) {
      const where = { compare: [{ attribute: 'version', operator, value }] } as const;
      if (await db.SignIn.update(key, { locked: true }, { where })) passed.push(value);
    }
    expect(passed).toEqual(passes);
  });

  it.each(['eq', 'ne', 'lt', 'lte', 'gt', 'gte'] as const)(
    'compare %s: fails on an absent attribute, unless orAbsent',
    async (operator) => {
      const key = { userId: `c4-${operator}` };
      await db.SignIn.create({ ...key, total: 0 });
      const comparison = { attribute: 'version', operator, value: 5 } as const;
      expect(
        await db.SignIn.update(key, { locked: true }, { where: { compare: [comparison] } }),
      ).toBeUndefined();
      expect(
        await db.SignIn.update(
          key,
          { locked: true },
          { where: { compare: [{ ...comparison, orAbsent: true }] } },
        ),
      ).toMatchObject({ locked: true });
    },
  );

  it('needs all of its parts to pass', async () => {
    const key = { userId: 'c5' };
    await db.SignIn.create({ ...key, total: 5, version: 1 });
    const range = [
      { attribute: 'version', operator: 'gt', value: 0 },
      { attribute: 'version', operator: 'lt', value: 9, orAbsent: true },
    ] as const;
    const attempt = (total: number, absent: 'locked' | 'version' = 'locked') =>
      db.SignIn.update(key, { total: 5 }, { where: { absent, equals: { total }, compare: range } });
    expect(await attempt(4)).toBeUndefined();
    expect(await attempt(5, 'version')).toBeUndefined();
    expect(await attempt(5)).toMatchObject({ total: 5 });
  });

  it('can test the audit fields', async () => {
    const key = { userId: 'c6' };
    const { modifiedAt } = await db.SignIn.create({ ...key, total: 0 });
    expect(
      await db.SignIn.update(key, { total: 1 }, { where: { equals: { modifiedAt: 'then' } } }),
    ).toBeUndefined();
    expect(
      await db.SignIn.update(key, { total: 1 }, { where: { equals: { modifiedAt } } }),
    ).toMatchObject({ total: 1 });
  });

  it('upserts conditionally, creating a missing item only if the condition allows it', async () => {
    const row = { userId: 'c7', total: 1 };
    expect(await db.SignIn.upsert(row, { where: { equals: { total: 1 } } })).toBeUndefined();
    expect(await db.SignIn.get(row)).toBeUndefined();

    expect(await db.SignIn.upsert(row, { where: { absent: 'total' } })).toMatchObject(row);
    expect(await db.SignIn.upsert(row, { where: { absent: 'total' } })).toBeUndefined();
    expect(
      await db.SignIn.upsert({ ...row, total: 2 }, { where: { equals: { total: 1 } } }),
    ).toMatchObject({ total: 2 });
  });

  it('deletes conditionally', async () => {
    const created = await db.SignIn.create({ userId: 'c8', total: 1 });
    expect(await db.SignIn.delete(created, { where: { equals: { total: 2 } } })).toBeUndefined();
    expect(await db.SignIn.get(created)).toEqual(created);
    expect(await db.SignIn.delete(created, { where: { equals: { total: 1 } } })).toEqual(created);
    expect(await db.SignIn.get(created)).toBeUndefined();
  });

  it('resolves to undefined when the item to update or delete is missing', async () => {
    const key = { userId: 'c9' };
    const where = { compare: [{ attribute: 'version', operator: 'eq', value: 1, orAbsent: true }] } as const;
    expect(await db.SignIn.update(key, { total: 1 }, { where })).toBeUndefined();
    expect(await db.SignIn.update(key, { total: 1 }, { where: {} })).toBeUndefined();
    expect(await db.SignIn.delete(key, { where })).toBeUndefined();
    expect(await db.SignIn.get(key)).toBeUndefined();
  });

  it('with strict, a delete still rejects a missing item but not a failed condition', async () => {
    const created = await db.SignIn.create({ userId: 'c10', total: 1 });
    const options = { strict: true, where: { equals: { total: 2 } } } as const;
    expect(await db.SignIn.delete(created, options)).toBeUndefined();
    await expect(db.SignIn.delete({ userId: 'c10-missing' }, options)).rejects.toMatchObject({
      name: 'ConditionalCheckFailedException',
    });
  });

  it('refuses an undefined value before sending it, rather than skip the condition', async () => {
    const version = undefined as unknown as number;
    await expect(
      offline.SignIn.update({ userId: 'c' }, { total: 1 }, { where: { equals: { version } } }),
    ).rejects.toThrow('NEXT_SIGN_IN: the condition on "version" has no value');
    await expect(
      offline.SignIn.delete(
        { userId: 'c' },
        { where: { compare: [{ attribute: 'version', operator: 'eq', value: version }] } },
      ),
    ).rejects.toThrow('NEXT_SIGN_IN: the condition on "version" has no value');
  });

  it('supports optimistic locking on a version that may be absent', async () => {
    const key = { userId: 'c11' };
    await db.SignIn.create({ ...key, total: 0 });
    const save = (total: number, read: number) =>
      db.SignIn.update(
        key,
        { total, version: read + 1 },
        {
          where: {
            compare: [{ attribute: 'version', operator: 'eq', value: read, orAbsent: read === 0 }],
          },
        },
      );
    expect(await save(1, 0)).toMatchObject({ total: 1, version: 1 });
    expect(await save(2, 0)).toBeUndefined();
    expect(await save(2, 1)).toMatchObject({ total: 2, version: 2 });
  });
});

describe('add', () => {
  it('increments and decrements, alone or with a patch', async () => {
    const key = { userId: 'a1' };
    const created = await db.SignIn.create({ ...key, total: 5, version: 1 });
    expect(await db.SignIn.update(key, {}, { add: { total: 2 } })).toEqual({
      ...created,
      total: 7,
      modifiedAt: expect.any(String),
    });
    expect(
      await db.SignIn.update(
        key,
        { locked: true },
        { add: { total: -3, version: 1 }, remove: ['lastFailedAt'] },
      ),
    ).toMatchObject({ total: 4, version: 2, locked: true });
  });

  it('works without audit fields to write alongside it', async () => {
    const key = { boardId: 'a2' };
    await db.Score.upsert({ ...key, points: 0 }, { add: { points: 3 } });
    expect(await db.Score.update(key, {}, { add: { points: 4 } })).toMatchObject({ points: 7 });
  });

  it('counts an absent attribute, or a missing item, from zero', async () => {
    const row = { userId: 'a3', total: 0 };
    expect(await db.SignIn.upsert(row, { add: { failures: 1 } })).toMatchObject({ failures: 1 });
    expect(await db.SignIn.upsert(row, { add: { failures: 1 } })).toMatchObject({ failures: 2 });
  });

  it("wins over the row's own value in an upsert, so a row that was read can be passed back", async () => {
    const created = await db.SignIn.create({ userId: 'a4', total: 5 });
    await db.SignIn.update(created, {}, { add: { total: 1 } });
    expect(await db.SignIn.upsert(created, { add: { total: 1 } })).toMatchObject({ total: 7 });
  });

  it('ignores an undefined amount', async () => {
    const created = await db.SignIn.create({ userId: 'a5', total: 5 });
    expect(
      await db.SignIn.update(created, { total: 6 }, { add: { total: undefined } }),
    ).toMatchObject({ total: 6 });
  });

  it('loses no counts when writes race', async () => {
    const created = await db.SignIn.create({ userId: 'a6', total: 0 });
    await Promise.all(
      Array.from({ length: 10 }, () => db.SignIn.update(created, {}, { add: { total: 1 } })),
    );
    expect(await db.SignIn.get(created)).toMatchObject({ total: 10 });
  });

  it('supports a capped counter', async () => {
    const row = { userId: 'a7', total: 0 };
    const attempt = () =>
      db.SignIn.upsert(row, {
        add: { failures: 1 },
        where: { compare: [{ attribute: 'failures', operator: 'lt', value: 2, orAbsent: true }] },
      });
    expect(await attempt()).toMatchObject({ failures: 1 });
    expect(await attempt()).toMatchObject({ failures: 2 });
    expect(await attempt()).toBeUndefined();
    expect(await db.SignIn.get(row)).toMatchObject({ failures: 2 });
  });

  it.each([
    ['locked', 'is not a number'],
    ['level', 'is not a number'],
    ['PK', 'is not a number'],
    ['rank', 'is part of a key'],
  ])('refuses to add to %s, before sending it', async (name, reason) => {
    await expect(
      offline.SignIn.update({ userId: 'a' }, {}, { add: { [name]: 1 } as never }),
    ).rejects.toThrow(`NEXT_SIGN_IN: can't add to "${name}", which ${reason}`);
  });

  it('refuses to add to an attribute the same update sets', async () => {
    await expect(
      offline.SignIn.update({ userId: 'a' }, { total: 5 }, { add: { total: 1 } }),
    ).rejects.toThrow('NEXT_SIGN_IN: can\'t both add to and set "total"');
  });

  it('refuses to add to an attribute it also removes', async () => {
    await expect(
      offline.SignIn.update({ userId: 'a' }, {}, { add: { failures: 1 }, remove: ['failures'] }),
    ).rejects.toThrow('NEXT_SIGN_IN: can\'t both add to and remove "failures"');
  });
});

describe('isConditionFailure', () => {
  it("recognises a single write's failed condition, and nothing else", async () => {
    const created = await db.SignIn.create({ userId: 'f1', total: 0 });
    const failureOf = (write: Promise<unknown>) => write.then(() => undefined, (error: unknown) => error);
    const missing = { userId: 'f1-missing' };
    expect(isConditionFailure(await failureOf(db.SignIn.create(created)))).toBe(true);
    expect(isConditionFailure(await failureOf(db.SignIn.update(missing, { total: 1 })))).toBe(true);
    expect(isConditionFailure(await failureOf(db.SignIn.delete(missing, { strict: true })))).toBe(true);
    expect(isConditionFailure(await failureOf(offline.SignIn.create(created)))).toBe(false);
    expect(isConditionFailure(undefined)).toBe(false);
  });
});

describe('conflicts with a running transaction', () => {
  /** Rejects the first `conflicts` requests as DynamoDB does; local DynamoDB never conflicts by itself. */
  const withConflicts = (conflicts: number) => {
    const client = makeClient();
    const sent = { attempts: 0 };
    client.middlewareStack.add(
      (next) => async (args) => {
        sent.attempts += 1;
        if (sent.attempts <= conflicts) {
          throw new TransactionConflictException({ message: 'conflict', $metadata: {} });
        }
        return next(args);
      },
      { step: 'initialize' },
    );
    return { db: makeDb(client), sent };
  };

  it('retries every kind of write', async () => {
    const row = { userId: 'r1', total: 1 };
    const create = withConflicts(1);
    expect(await create.db.SignIn.create(row)).toMatchObject(row);
    const upsert = withConflicts(2);
    expect(await upsert.db.SignIn.upsert(row)).toMatchObject(row);
    const update = withConflicts(4);
    expect(await update.db.SignIn.update(row, {}, { add: { total: 1 } })).toMatchObject({ total: 2 });
    const remove = withConflicts(1);
    expect(await remove.db.SignIn.delete(row)).toMatchObject({ total: 2 });
    expect([create, upsert, update, remove].map(({ sent }) => sent.attempts)).toEqual([2, 3, 5, 2]);
  });

  it('gives up after five attempts, even with a condition', async () => {
    const { db, sent } = withConflicts(5);
    await expect(
      db.SignIn.update({ userId: 'r2' }, { total: 1 }, { where: { absent: 'version' } }),
    ).rejects.toMatchObject({ name: 'TransactionConflictException' });
    expect(sent.attempts).toBe(5);
  });

  it('never retries a failed condition', async () => {
    const { db, sent } = withConflicts(0);
    await expect(db.SignIn.update({ userId: 'r3' }, { total: 1 })).rejects.toSatisfy(isConditionFailure);
    expect(sent.attempts).toBe(1);
  });
});

async function _conditionsAndCountersAreStrictlyTyped(client: DynamoClient<typeof entities, Actor>) {
  const key = { userId: 'u' };
  const row = { ...key, total: 1 };
  const where = { equals: { total: 1 } };

  const total: number = (await client.SignIn.update(key, {}, { add: { total: 1 } })).total;
  // @ts-expect-error - may be undefined with a condition
  void (await client.SignIn.update(key, {}, { where })).total;
  // @ts-expect-error - may be undefined with a condition
  void (await client.SignIn.upsert(row, { where })).total;
  // @ts-expect-error - may be undefined with a condition, even if strict
  void (await client.SignIn.delete(key, { strict: true, where })).total;

  // @ts-expect-error - not an attribute
  void client.SignIn.update(key, {}, { where: { absent: 'nope' } });
  // @ts-expect-error - total is a number
  void client.SignIn.update(key, {}, { where: { equals: { total: '1' } } });
  // @ts-expect-error - total is a number
  void client.SignIn.update(key, {}, { where: { compare: [{ attribute: 'total', operator: 'eq', value: '1' }] } });
  // @ts-expect-error - booleans have no order
  void client.SignIn.update(key, {}, { where: { compare: [{ attribute: 'locked', operator: 'lt', value: true }] } });

  // @ts-expect-error - locked is not a number
  void client.SignIn.update(key, {}, { add: { locked: 1 } });
  // @ts-expect-error - level only allows certain numbers
  void client.SignIn.update(key, {}, { add: { level: 1 } });
  // @ts-expect-error - rank is part of an index key
  void client.SignIn.update(key, {}, { add: { rank: 1 } });
  // @ts-expect-error - year is part of the table key
  void client.Valuation.update({ portfolioId: 'p', year: 1 }, {}, { add: { year: 1 } });
  // @ts-expect-error - there's nothing to add to in this entity
  void client.Membership.update({ groupId: 'g', userId: 'u' }, {}, { add: { role: 1 } });
  void total;
}
void _conditionsAndCountersAreStrictlyTyped;
