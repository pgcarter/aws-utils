import { defineEntity, opaque } from '../../src/next/index.js';

/** Key values are unique to these tests: every file shares one table. */
export const membershipEntity = defineEntity('NEXT_MEMBERSHIP', {
  description: "A user's membership of a group, listed under the user in GSI1",
  attributes: {
    groupId: { type: 'string' },
    userId: { type: 'string' },
    role: { type: { oneOf: ['owner', 'member'] } },
    note: { type: 'string', optional: true },
  },
  key: { PK: 'NEXT_GROUP#{groupId}', SK: 'MEMBER#{userId}' },
  indexes: { GSI1: { PK: 'NEXT_USER_GROUPS#{userId}', SK: 'GROUP#{groupId}' } },
  queries: {
    members: { index: 'key', begins: 'MEMBER#' },
    forUser: { index: 'GSI1', begins: 'GROUP#' },
  },
});

export const valuationEntity = defineEntity('NEXT_VALUATION', {
  attributes: {
    portfolioId: { type: 'string' },
    year: { type: 'number' },
    final: { type: 'boolean' },
    holdings: { type: opaque<{ symbol: string; units: number }[]>('Holding[]') },
    archivedAt: { type: 'string', optional: true },
  },
  key: { PK: 'NEXT_PORTFOLIO#{portfolioId}', SK: 'YEAR#{year}' },
  indexes: { GSI1: { PK: 'NEXT_ARCHIVE', SK: '{archivedAt}#{portfolioId}', sparse: true } },
  audit: false,
});

export const taskEntity = defineEntity('NEXT_TASK', {
  attributes: {
    taskId: { type: 'string' },
    owner: { type: 'string' },
    status: { type: { oneOf: ['open', 'done'] } },
    dueAt: { type: 'string', optional: true },
    note: { type: 'string', optional: true },
  },
  key: { PK: 'NEXT_TASK#{taskId}', SK: 'TASK' },
  indexes: {
    // Open or done tasks by due date; tasks with no due date aren't listed.
    GSI1: { PK: 'NEXT_DUE#{status}', SK: '{dueAt}#{taskId}', sparse: true },
    GSI2: { PK: 'NEXT_OWNER#{owner}', SK: '{status}#{taskId}' },
  },
});

/** Shares the membership's key, as two entities might by mistake. */
export const lookalikeEntity = defineEntity('NEXT_LOOKALIKE', {
  attributes: {
    groupId: { type: 'string' },
    userId: { type: 'string' },
    note: { type: 'string', optional: true },
  },
  key: { PK: 'NEXT_GROUP#{groupId}', SK: 'MEMBER#{userId}' },
});

export const signInEntity = defineEntity('NEXT_SIGN_IN', {
  attributes: {
    userId: { type: 'string' },
    failures: { type: 'number', optional: true },
    version: { type: 'number', optional: true },
    lastFailedAt: { type: 'string', optional: true },
    locked: { type: 'boolean', optional: true },
    level: { type: { oneOf: [1, 2] }, optional: true },
    rank: { type: 'number', optional: true },
    total: { type: 'number' },
  },
  key: { PK: 'NEXT_SIGN_IN#{userId}', SK: 'SIGN_IN' },
  indexes: { GSI1: { PK: 'NEXT_RANKED', SK: '{rank}', sparse: true } },
  queries: { ranked: { index: 'GSI1' } },
});

export const scoreEntity = defineEntity('NEXT_SCORE', {
  attributes: { boardId: { type: 'string' }, points: { type: 'number' } },
  key: { PK: 'NEXT_SCORE#{boardId}', SK: 'SCORE' },
  audit: false,
});

export const priceEntity = defineEntity('NEXT_PRICE', {
  attributes: {
    symbol: { type: 'string' },
    date: { type: 'string' },
    close: { type: 'number' },
    source: { type: 'string', optional: true },
  },
  key: { PK: 'NEXT_PRICES#{symbol}', SK: 'PRICE#{date}' },
  indexes: { GSI1: { PK: 'NEXT_SOURCE#{source}', SK: '{date}#{symbol}', sparse: true } },
  queries: {
    all: { index: 'key' },
    on: { index: 'key', equals: 'PRICE#{date}' },
    during: { index: 'key', begins: 'PRICE#{date}' },
    upTo: { index: 'key', between: ['PRICE#', 'PRICE#{date}'] },
    fromSource: { index: 'GSI1' },
    fromSourceOn: { index: 'GSI1', begins: '{date}#' },
    fromSourceUpTo: { index: 'GSI1', between: ['0', '{date}#~'] },
    fromSourceExactly: { index: 'GSI1', equals: '{date}#{symbol}' },
  },
  audit: false,
});

export const wideEntity = defineEntity('NEXT_WIDE', {
  attributes: { wideId: { type: 'string' }, part: { type: 'number' }, text: { type: 'string' } },
  key: { PK: 'NEXT_WIDE#{wideId}', SK: 'PART#{part}' },
  queries: { parts: { index: 'key', begins: 'PART#' } },
  audit: false,
});

export const eventEntity = defineEntity('NEXT_EVENT', {
  attributes: {
    streamId: { type: 'string' },
    seq: { type: 'string' },
    day: { type: 'string' },
    kind: { type: 'string' },
  },
  key: { PK: 'NEXT_EVENTS#{streamId}', SK: 'EVENT#{seq}' },
  // Many events share an index sort key.
  indexes: { GSI1: { PK: 'NEXT_DAY#{day}', SK: 'KIND#{kind}' } },
  queries: {
    inStream: { index: 'key', begins: 'EVENT#' },
    upTo: { index: 'key', between: ['EVENT#', 'EVENT#{seq}'] },
    from: { index: 'key', between: ['EVENT#{seq}', 'EVENT#~'] },
    onDay: { index: 'GSI1' },
    onDayOfKind: { index: 'GSI1', begins: 'KIND#{kind}' },
    onDayUpToKind: { index: 'GSI1', between: ['KIND#', 'KIND#{kind}'] },
  },
  audit: false,
});

export const entities = {
  Event: eventEntity,
  Lookalike: lookalikeEntity,
  Membership: membershipEntity,
  Price: priceEntity,
  Score: scoreEntity,
  SignIn: signInEntity,
  Task: taskEntity,
  Valuation: valuationEntity,
  Wide: wideEntity,
};
