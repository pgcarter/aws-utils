import { beforeAll, describe, expect, test } from 'vitest';
import { handwritten } from '../src/handwritten.js';
import entities from '../src/table.dynamo';
import { makeDb } from './client.js';

const fromSchema = makeDb(entities);
const byHand = makeDb(handwritten);

describe('a client built from a .dynamo file', () => {
  test('writes the same items as one built from hand-written definitions', async () => {
    await fromSchema.WatchlistGroupMembership.create({ groupId: 'g1', userId: 'u1', role: 'owner' });
    await fromSchema.Valuation.create({
      portfolioId: 'p1',
      year: 2025,
      final: true,
      basis: 'cost',
      holdings: [{ symbol: 'BHP', units: 10 }],
      tags: { broker: null },
    });

    expect(await byHand.WatchlistGroupMembership.get({ groupId: 'g1', userId: 'u1' })).toMatchObject({
      groupId: 'g1',
      userId: 'u1',
      role: 'owner',
      createdBy: { id: 'tester' },
    });
    const valuation = await byHand.Valuation.get({ portfolioId: 'p1', year: 2025 });
    expect(valuation).toMatchObject({
      portfolioId: 'p1',
      year: 2025,
      final: true,
      basis: 'cost',
      holdings: [{ symbol: 'BHP', units: 10 }],
      tags: { broker: null },
    });
    expect(valuation).not.toHaveProperty('createdAt');
    expect(await byHand.WatchlistGroupMembership.forUser({ userId: 'u1' })).toMatchObject([{ groupId: 'g1' }]);
  });

  describe('runs each named query as a hand-written one does', () => {
    beforeAll(async () => {
      const prices = [
        { date: '2025-01-02', close: 41.5, source: 'asx' },
        { date: '2025-01-03', close: 42 },
        { date: '2025-01-06', close: 42.25, source: 'asx' },
      ];
      for (const price of prices) {
        await fromSchema.ClosingPrice.create({ kind: 'ASX', symbol: 'BHP', ...price });
      }
    });

    const dates = (items: { date: string }[]) => items.map(({ date }) => date);
    const listing = { kind: 'ASX', symbol: 'BHP' } as const;

    test.each([
      ['with no condition', () => fromSchema.ClosingPrice.history(listing), () => byHand.ClosingPrice.history(listing), ['2025-01-02', '2025-01-03', '2025-01-06']],
      ['with equals', () => fromSchema.ClosingPrice.on({ ...listing, date: '2025-01-03' }), () => byHand.ClosingPrice.on({ ...listing, date: '2025-01-03' }), ['2025-01-03']],
      ['with between', () => fromSchema.ClosingPrice.upTo({ ...listing, date: '2025-01-03' }), () => byHand.ClosingPrice.upTo({ ...listing, date: '2025-01-03' }), ['2025-01-02', '2025-01-03']],
      ['on a sparse index', () => fromSchema.ClosingPrice.fromSource({ source: 'asx' }), () => byHand.ClosingPrice.fromSource({ source: 'asx' }), ['2025-01-02', '2025-01-06']],
      ['with between on an index', () => fromSchema.ClosingPrice.fromSourceSince({ source: 'asx', date: '2025-01-03' }), () => byHand.ClosingPrice.fromSourceSince({ source: 'asx', date: '2025-01-03' }), ['2025-01-06']],
    ])('%s', async (_, viaSchema, viaHand, expected) => {
      const items = await viaSchema();
      expect(dates(items)).toEqual(expected);
      expect(items).toEqual(await viaHand());
    });

    test('need every parameter, as hand-written queries do, even one for an optional attribute', () => {
      // Never called: the check is that these lines type-check.
      const calls = () => [
        // @ts-expect-error `source` is optional on a price, but the query needs it.
        fromSchema.ClosingPrice.fromSource({}),
        // @ts-expect-error The same query, defined by hand.
        byHand.ClosingPrice.fromSource({}),
      ];
      expect(calls).toBeTypeOf('function');
    });
  });
});
