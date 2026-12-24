import { defineEntity, opaque } from '@bm8/aws-dynamodb';
import type { Holding } from './types.js';

/** The same table as `table.dynamo`, written by hand. */
export const handwritten = {
  WatchlistGroup: defineEntity('WATCHLIST_GROUP', {
    description: 'A named list of equities that its members watch together',
    attributes: {
      groupId: { type: 'string' },
      ownerId: { type: 'string' },
      name: { type: 'string' },
      deletedAt: { type: 'string', optional: true },
    },
    key: { PK: 'GROUP#{groupId}', SK: 'GROUP' },
  }),
  Valuation: defineEntity('VALUATION', {
    description: "A portfolio's value at the end of a year.\nFinal once the year's prices are in.",
    attributes: {
      portfolioId: { type: 'string' },
      year: { type: 'number' },
      final: { type: 'boolean' },
      basis: { type: { oneOf: ['cost', 'market'] } },
      level: { type: { oneOf: [1, 2, 3] }, optional: true },
      mood: { type: { oneOf: ['calm', "it's", 'say "hi"', '// not a comment'] }, optional: true },
      holdings: { type: opaque<Holding[]>('Holding[]') },
      tags: { type: opaque<Record<string, string | null>>('Record<string, string | null>') },
    },
    key: { PK: 'PORTFOLIO#{portfolioId}', SK: 'YEAR#{year}' },
    audit: false,
  }),
  WatchlistGroupMembership: defineEntity('WATCHLIST_GROUP_MEMBERSHIP', {
    description: "A user's membership of a watchlist group, listed under the user in GSI1",
    attributes: {
      groupId: { type: 'string' },
      userId: { type: 'string' },
      role: { type: { oneOf: ['owner', 'member'] } },
    },
    key: { PK: 'GROUP#{groupId}', SK: 'MEMBER#{userId}' },
    indexes: { GSI1: { PK: 'USER_GROUPS#{userId}', SK: 'GROUP#{groupId}' } },
    queries: {
      members: { index: 'key', begins: 'MEMBER#' },
      forUser: { index: 'GSI1', begins: 'GROUP#' },
    },
  }),
  ClosingPrice: defineEntity('CLOSING_PRICE', {
    description: 'A closing price, listed by source in GSI2 when it has one',
    attributes: {
      kind: { type: { oneOf: ['ASX', 'NZX'] } },
      symbol: { type: 'string' },
      date: { type: 'string' },
      close: { type: 'number' },
      source: { type: 'string', optional: true },
    },
    key: { PK: 'LISTING#{kind}#{symbol}', SK: 'PRICE#{date}' },
    indexes: { GSI2: { PK: 'SOURCE#{source}', SK: '{date}#{kind}#{symbol}', sparse: true } },
    queries: {
      history: { index: 'key' },
      on: { index: 'key', equals: 'PRICE#{date}' },
      upTo: { index: 'key', between: ['PRICE#', 'PRICE#{date}'] },
      fromSource: { index: 'GSI2' },
      fromSourceSince: { index: 'GSI2', between: ['{date}#', '~'] },
    },
    audit: false,
  }),
};
