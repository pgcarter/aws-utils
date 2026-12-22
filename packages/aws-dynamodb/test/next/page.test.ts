import type { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type DynamoClient, InvalidAfterError, type Page } from '../../src/next/index.js';
import type { Actor } from '../fixtures';
import { makeClient, makeDb, offline } from './client';
import type { entities } from './fixtures';

let rawClient: DynamoDBClient;
let db: DynamoClient<typeof entities, Actor>;

const SEQS = ['01', '02', '03', '04', '05', '06', '07'];

/** Reads every page, returning the `seq`s on each. */
const walk = async (
  read: (after?: string) => Promise<Page<{ seq: string }>>,
): Promise<string[][]> => {
  const pages: string[][] = [];
  let after: string | undefined;
  do {
    const { items, next } = await read(after);
    pages.push(items.map(({ seq }) => seq));
    after = next;
  } while (after !== undefined);
  return pages;
};

beforeAll(async () => {
  rawClient = makeClient();
  db = makeDb(rawClient);
  for (const [i, seq] of SEQS.entries()) {
    const kind = i < 5 ? 'a' : 'b';
    await db.Event.create({ streamId: 'g1', seq, day: 'g-mon', kind });
  }
  await db.Event.create({ streamId: 'g2', seq: '01', day: 'g-tue', kind: 'a' });
});

afterAll(() => {
  rawClient.destroy();
});

describe('page', () => {
  it('returns full rows and where to continue from', async () => {
    const { items, next } = await db.Event.inStream.page({ streamId: 'g1' }, { limit: 2 });
    expect(items).toEqual([
      await db.Event.get({ streamId: 'g1', seq: '01' }),
      await db.Event.get({ streamId: 'g1', seq: '02' }),
    ]);
    expect(next).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(await db.Event.inStream.page({ streamId: 'g-none' }, { limit: 2 })).toEqual({
      items: [],
      next: undefined,
    });
  });

  it('walks the table in both orders, with only the last page short', async () => {
    const pages = (newestFirst: boolean, limit: number) =>
      walk((after) =>
        db.Event.inStream.page({ streamId: 'g1' }, { limit, after, newestFirst, consistent: true }),
      );
    expect(await pages(false, 3)).toEqual([['01', '02', '03'], ['04', '05', '06'], ['07']]);
    expect(await pages(true, 3)).toEqual([['07', '06', '05'], ['04', '03', '02'], ['01']]);
    expect(await pages(false, 50)).toEqual([SEQS]);
  });

  it('may end with an empty page if the data ends on a page boundary', async () => {
    const pages = await walk((after) =>
      db.Event.inStream.page({ streamId: 'g1' }, { limit: 7, after }),
    );
    expect(pages[0]).toEqual(SEQS);
    expect(pages.slice(1).flat()).toEqual([]);
  });

  it.each([false, true])(
    'walks an index whose items have equal sort keys once each (newestFirst: %s)',
    async (newestFirst) => {
      for (const limit of [1, 2, 3]) {
        const pages = await walk((after) =>
          db.Event.onDay.page({ day: 'g-mon' }, { limit, after, newestFirst }),
        );
        expect(pages.flat().toSorted()).toEqual(SEQS);
        const ofKind = await walk((after) =>
          db.Event.onDayOfKind.page({ day: 'g-mon', kind: 'a' }, { limit, after, newestFirst }),
        );
        expect(ofKind.flat().toSorted()).toEqual(['01', '02', '03', '04', '05']);
      }
    },
  );

  it('fills a page that is over 1 MB', async () => {
    const text = 'x'.repeat(300_000);
    for (let part = 0; part < 8; part += 1) await db.Wide.create({ wideId: 'g3', part, text });
    const first = await db.Wide.parts.page({ wideId: 'g3' }, { limit: 6 });
    expect(first.items.map(({ part }) => part)).toEqual([0, 1, 2, 3, 4, 5]);
    const last = await db.Wide.parts.page({ wideId: 'g3' }, { limit: 6, after: first.next });
    expect(last.items.map(({ part }) => part)).toEqual([6, 7]);
    expect(last.next).toBeUndefined();
  });

  it('continues past an item deleted since, and through keys with any characters', async () => {
    const seqs = ['a "quoted"', 'b/é+=', 'c 漢字 🎉', 'd'];
    for (const seq of seqs) await db.Event.create({ streamId: 'g4 ü', seq, day: 'g-any', kind: 'a' });
    const read = (after?: string) => db.Event.inStream.page({ streamId: 'g4 ü' }, { limit: 1, after });
    const first = await read();
    await db.Event.delete({ streamId: 'g4 ü', seq: seqs[0]! });
    expect((await walk((after) => read(after ?? first.next))).flat()).toEqual(seqs.slice(1));
  });

  it('continues with a different range if the last item is inside it', async () => {
    const { next } = await db.Event.upTo.page({ streamId: 'g1', seq: '03' }, { limit: 2 });
    const { items } = await db.Event.upTo.page({ streamId: 'g1', seq: '04' }, { limit: 9, after: next });
    expect(items.map(({ seq }) => seq)).toEqual(['03', '04']);
  });

  it('ends with an empty page if the last item is on the final bound of the range', async () => {
    const read = (seq: string, options: { limit: number; after?: string; newestFirst?: boolean }) =>
      db.Event.upTo.page({ streamId: 'g1', seq }, options);
    const { next } = await read('07', { limit: 5 });
    expect(await read('05', { limit: 2, after: next })).toEqual({ items: [], next: undefined });

    // Newest first, the range ends at its lower bound, which is 03 here.
    const down = { newestFirst: true, limit: 5 };
    const later = await db.Event.inStream.page({ streamId: 'g1' }, down);
    const [query, order, ...key] = JSON.parse(Buffer.from(later.next!, 'base64url').toString());
    expect([query, order, key]).toEqual(['NEXT_EVENT.inStream', true, ['NEXT_EVENTS#g1', 'EVENT#03']]);
    const after = Buffer.from(JSON.stringify(['NEXT_EVENT.from', true, ...key])).toString('base64url');
    expect(await db.Event.from.page({ streamId: 'g1', seq: '03' }, { ...down, after })).toEqual({
      items: [],
      next: undefined,
    });
  });

  it('continues an index range whose final sort key is shared', async () => {
    const pages = await walk((after) =>
      db.Event.onDayUpToKind.page({ day: 'g-mon', kind: 'a' }, { limit: 2, after }),
    );
    expect(pages.flat().toSorted()).toEqual(['01', '02', '03', '04', '05']);
  });

  it.each([0, 1.5, undefined])('refuses %s as a limit, before sending it', async (limit) => {
    await expect(
      offline.Event.inStream.page({ streamId: 'g' }, { limit } as never),
    ).rejects.toThrow(new RangeError(`NEXT_EVENT.inStream: limit must be a positive integer, got ${limit}`));
  });
});

describe('after', () => {
  const page = { limit: 2 };

  it('is refused if it came from another query, partition, order or range', async () => {
    const stream = (await db.Event.inStream.page({ streamId: 'g1' }, page)).next!;
    const day = (await db.Event.onDay.page({ day: 'g-mon' }, page)).next!;
    const range = (await db.Event.upTo.page({ streamId: 'g1', seq: '05' }, { limit: 4 })).next!;
    const ofKind = (await db.Event.onDayOfKind.page({ day: 'g-mon', kind: 'a' }, page)).next!;
    const mismatches = [
      () => offline.Event.upTo.page({ streamId: 'g1', seq: '09' }, { ...page, after: stream }),
      () => offline.Event.onDay.page({ day: 'g-mon' }, { ...page, after: stream }),
      () => offline.Event.inStream.page({ streamId: 'g1' }, { ...page, after: day }),
      () => offline.Event.inStream.page({ streamId: 'g2' }, { ...page, after: stream }),
      () => offline.Event.onDay.page({ day: 'g-tue' }, { ...page, after: day }),
      () => offline.Event.inStream.page({ streamId: 'g1' }, { ...page, after: stream, newestFirst: true }),
      () => offline.Event.upTo.page({ streamId: 'g1', seq: '03' }, { ...page, after: range }),
      () => offline.Event.onDayOfKind.page({ day: 'g-mon', kind: 'b' }, { ...page, after: ofKind }),
    ];
    for (const read of mismatches) {
      await expect(read(), read.toString()).rejects.toBeInstanceOf(InvalidAfterError);
    }
  });

  it('is refused if it is malformed or altered', async () => {
    const next = (await db.Event.inStream.page({ streamId: 'g1' }, page)).next!;
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const malformed = [
      '',
      'nonsense',
      '%%%',
      `${next}=`,
      `${next}!`,
      next.slice(0, -4),
      encode(null),
      encode({}),
      encode([]),
      encode(['NEXT_EVENT.inStream', false, 'NEXT_EVENTS#g1']),
      encode(['NEXT_EVENT.inStream', false, 'NEXT_EVENTS#g1', 5]),
      encode(['NEXT_EVENT.inStream', false, 'NEXT_EVENTS#g1', 'EVENT#01', 'extra']),
      encode(['NEXT_EVENT.inStream', false, 'NEXT_EVENTS#g1', 'OTHER#01']),
      encode(['NEXT_EVENT.inStream', false, 'NEXT_EVENTS#g1', `EVENT#${'x'.repeat(1024)}`]),
      [next],
      null,
    ];
    for (const after of malformed) {
      const read = offline.Event.inStream.page({ streamId: 'g1' }, { ...page, after } as never);
      await expect(read, JSON.stringify(after)).rejects.toMatchObject({
        name: 'InvalidAfterError',
        message:
          'NEXT_EVENT.inStream: "after" must be the "next" of an earlier page, read with the same parameters and order',
      });
    }
  });
});

async function _pagesAreStrictlyTyped(client: DynamoClient<typeof entities, Actor>) {
  const params = { streamId: 's' };
  const { items, next } = await client.Event.inStream.page(params, { limit: 1 });
  const seq: string | undefined = items[0]?.seq;
  const after: string | undefined = next;
  void [seq, after];
  await client.SignIn.ranked.page({}, { limit: 1 });
  // @ts-expect-error - limit is required
  await client.Event.inStream.page(params);
  // @ts-expect-error - limit is required
  await client.Event.inStream.page(params, { newestFirst: true });
  // @ts-expect-error - a page is limited already
  await client.Event.inStream.page(params, { limit: 1, max: 5 });
  // @ts-expect-error - day is needed
  await client.Event.onDay.page({}, { limit: 1 });
  // @ts-expect-error - DynamoDB can't read an index consistently
  await client.Event.onDay.page({ day: 'd' }, { limit: 1, consistent: true });
  // @ts-expect-error - only pages continue from another
  await client.Event.inStream(params, { after: 'x' });
}
void _pagesAreStrictlyTyped;
