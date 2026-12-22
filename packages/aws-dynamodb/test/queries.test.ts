import type { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DynamoClient } from '../src/index.js';
import type { Actor, entities } from './fixtures';
import { makeClient, makeDb, offline } from './client';

let rawClient: DynamoDBClient;
let db: DynamoClient<typeof entities, Actor>;

const dates = (rows: { date: string }[]) => rows.map(({ date }) => date);

beforeAll(async () => {
  rawClient = makeClient();
  db = makeDb(rawClient);
  const prices = [
    { symbol: 'q1', date: '2026-01-30', close: 1, source: 'q-asx' },
    { symbol: 'q1', date: '2026-02-01', close: 2, source: 'q-asx' },
    { symbol: 'q1', date: '2026-02-02', close: 3 },
    { symbol: 'q1', date: '2026-03-01', close: 4, source: 'q-asx' },
    { symbol: 'q2', date: '2026-02-01', close: 5, source: 'q-asx' },
  ];
  for (const price of prices) await db.Price.create(price);
});

afterAll(() => {
  rawClient.destroy();
});

describe('named queries', () => {
  it('with no condition, return the whole partition in sort key order, as full rows', async () => {
    const rows = await db.Price.all({ symbol: 'q1' });
    expect(dates(rows)).toEqual(['2026-01-30', '2026-02-01', '2026-02-02', '2026-03-01']);
    expect(rows[2]).toEqual({
      PK: 'PRICES#q1',
      SK: 'PRICE#2026-02-02',
      type: 'PRICE',
      symbol: 'q1',
      date: '2026-02-02',
      close: 3,
    });
    expect(await db.Price.all({ symbol: 'q-none' })).toEqual([]);
  });

  it('match a prefix, an exact sort key or an inclusive range on the table key', async () => {
    expect(dates(await db.Price.during({ symbol: 'q1', date: '2026-02' }))).toEqual([
      '2026-02-01',
      '2026-02-02',
    ]);
    expect(dates(await db.Price.on({ symbol: 'q1', date: '2026-02-01' }))).toEqual(['2026-02-01']);
    expect(await db.Price.on({ symbol: 'q1', date: '2026-02' })).toEqual([]);
    expect(dates(await db.Price.upTo({ symbol: 'q1', date: '2026-02-01' }))).toEqual([
      '2026-01-30',
      '2026-02-01',
    ]);
  });

  it('do the same on an index', async () => {
    const source = 'q-asx';
    const found = async (rows: Promise<{ date: string; symbol: string }[]>) =>
      (await rows).map(({ date, symbol }) => `${date} ${symbol}`);
    expect(await found(db.Price.fromSource({ source }))).toEqual([
      '2026-01-30 q1',
      '2026-02-01 q1',
      '2026-02-01 q2',
      '2026-03-01 q1',
    ]);
    expect(await found(db.Price.fromSourceOn({ source, date: '2026-02-01' }))).toEqual([
      '2026-02-01 q1',
      '2026-02-01 q2',
    ]);
    expect(await found(db.Price.fromSourceUpTo({ source, date: '2026-01-30' }))).toEqual([
      '2026-01-30 q1',
    ]);
    expect(
      await found(db.Price.fromSourceExactly({ source, date: '2026-02-01', symbol: 'q2' })),
    ).toEqual(['2026-02-01 q2']);
  });

  it('need no parameters if their partition has none', async () => {
    await db.SignIn.create({ userId: 'q3', total: 0, rank: 1 });
    expect(await db.SignIn.ranked()).toMatchObject([{ userId: 'q3' }]);
    expect(await db.SignIn.ranked({}, { limit: 1 })).toHaveLength(1);
  });

  it('read newest first, up to a limit, and consistently', async () => {
    const params = { symbol: 'q1' };
    expect(dates(await db.Price.all(params, { newestFirst: true }))).toEqual([
      '2026-03-01',
      '2026-02-02',
      '2026-02-01',
      '2026-01-30',
    ]);
    expect(dates(await db.Price.all(params, { newestFirst: true, limit: 1 }))).toEqual(['2026-03-01']);
    expect(dates(await db.Price.all(params, { limit: 2, consistent: true }))).toEqual([
      '2026-01-30',
      '2026-02-01',
    ]);
    expect(await db.Price.all(params, { limit: 9 })).toHaveLength(4);
  });

  it('ask DynamoDB for no more items than the limit, so they are not paid for', async () => {
    const send = vi.spyOn(DynamoDBDocumentClient.prototype, 'send');
    try {
      await db.Price.all({ symbol: 'q1' }, { limit: 2 });
      expect(send.mock.calls.map(([command]) => command.input)).toEqual([expect.objectContaining({ Limit: 2 })]);
    } finally {
      send.mockRestore();
    }
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'refuse %s as a limit or max, before sending it',
    async (value) => {
      await expect(offline.Price.all({ symbol: 'q' }, { limit: value })).rejects.toThrow(
        new RangeError(`PRICE.all: limit must be a positive integer, got ${value}`),
      );
      await expect(offline.Price.all({ symbol: 'q' }, { max: value })).rejects.toThrow(
        new RangeError(`PRICE.all: max must be a positive integer, got ${value}`),
      );
    },
  );

  it('refuse a missing or empty parameter, before sending it', async () => {
    await expect(offline.Price.on({ symbol: 'q', date: '' })).rejects.toThrow(
      'PRICE: key attribute "date" is missing or empty',
    );
    await expect(offline.Price.on({ symbol: 'q' } as never)).rejects.toThrow('"date"');
  });

  it('throw rather than return part of the data past max, unless there is a limit', async () => {
    const params = { symbol: 'q1' };
    await expect(db.Price.all(params, { max: 3 })).rejects.toThrow(
      'PRICE.all: found more than 3 items. Read a page at a time with .page(), set a limit, or raise max',
    );
    expect(await db.Price.all(params, { max: 4 })).toHaveLength(4);
    expect(await db.Price.all(params, { max: 1, limit: 3 })).toHaveLength(3);
  });

  it('read results over 1 MB completely, with and without a limit', async () => {
    const text = 'x'.repeat(300_000);
    for (let part = 0; part < 8; part += 1) await db.Wide.create({ wideId: 'q4', part, text });
    const parts = (rows: { part: number }[]) => rows.map(({ part }) => part);
    expect(parts(await db.Wide.parts({ wideId: 'q4' }))).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(parts(await db.Wide.parts({ wideId: 'q4' }, { limit: 6 }))).toEqual([0, 1, 2, 3, 4, 5]);
    await expect(db.Wide.parts({ wideId: 'q4' }, { max: 7 })).rejects.toThrow('more than 7');
  });
});

describe('the default max', () => {
  it('is 10,000 items', async () => {
    let extra = 1;
    let sent = 0;
    // Stands in for DynamoDB, as writing this many items would be slow: 9,999 items, then `extra` more.
    const client = makeClient();
    client.middlewareStack.add(
      (_next) => async () => {
        sent += 1;
        const isLast = sent % 2 === 0;
        return {
          response: {},
          output: {
            $metadata: {},
            Items: Array.from({ length: isLast ? extra : 9_999 }, () => ({ symbol: { S: 'q' } })),
            LastEvaluatedKey: isLast ? undefined : { PK: { S: 'p' }, SK: { S: 's' } },
          },
        };
      },
      { step: 'deserialize', priority: 'high' },
    );
    const many = makeDb(client);
    expect(await many.Price.all({ symbol: 'q' })).toHaveLength(10_000);
    extra = 2;
    await expect(many.Price.all({ symbol: 'q' })).rejects.toThrow('found more than 10000 items');
  });
});

async function _queriesAreStrictlyTyped(client: DynamoClient<typeof entities, Actor>) {
  const [price] = await client.Price.all({ symbol: 's' });
  const close: number | undefined = price?.close;
  const type: 'PRICE' | undefined = price?.type;
  void [close, type];

  // @ts-expect-error - date is part of the condition
  void client.Price.on({ symbol: 's' });
  // @ts-expect-error - close is not part of the query
  void client.Price.all({ symbol: 's', close: 1 });
  // @ts-expect-error - symbol is a string
  void client.Price.all({ symbol: 1 });
  // @ts-expect-error - source is optional in a row, but not in a query of its index
  void client.Price.fromSource({});
  // @ts-expect-error - parameters are needed
  void client.Price.all();
  // @ts-expect-error - this query has no parameters
  void client.SignIn.ranked({ userId: 'u' });
  void client.Price.all({ symbol: 's' }, { consistent: true });
  // @ts-expect-error - DynamoDB can't read an index consistently
  void client.Price.fromSource({ source: 's' }, { consistent: true });
  // @ts-expect-error - not a query
  void client.Price.nope;
  // @ts-expect-error - an entity without queries has none
  void client.Score.all;
}
void _queriesAreStrictlyTyped;
