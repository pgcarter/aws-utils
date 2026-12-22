import { defineEntity, opaque } from '../src/index.js';

export type Actor = { id: string };

export const TEST_ACTOR: Actor = { id: 'tester' };

export const getActor = (): Actor => TEST_ACTOR;

/** Key values are unique to these tests: every file shares one table. */
export const membershipEntity = defineEntity('MEMBERSHIP', {
  description: "A user's membership of a group, listed under the user in GSI1",
  attributes: {
    groupId: { type: 'string' },
    userId: { type: 'string' },
    role: { type: { oneOf: ['owner', 'member'] } },
    note: { type: 'string', optional: true },
  },
  key: { PK: 'GROUP#{groupId}', SK: 'MEMBER#{userId}' },
  indexes: { GSI1: { PK: 'USER_GROUPS#{userId}', SK: 'GROUP#{groupId}' } },
  queries: {
    members: { index: 'key', begins: 'MEMBER#' },
    forUser: { index: 'GSI1', begins: 'GROUP#' },
  },
});

export const valuationEntity = defineEntity('VALUATION', {
  attributes: {
    portfolioId: { type: 'string' },
    year: { type: 'number' },
    final: { type: 'boolean' },
    holdings: { type: opaque<{ symbol: string; units: number }[]>('Holding[]') },
    archivedAt: { type: 'string', optional: true },
  },
  key: { PK: 'PORTFOLIO#{portfolioId}', SK: 'YEAR#{year}' },
  indexes: { GSI1: { PK: 'ARCHIVE', SK: '{archivedAt}#{portfolioId}', sparse: true } },
  audit: false,
});

export const taskEntity = defineEntity('TASK', {
  attributes: {
    taskId: { type: 'string' },
    owner: { type: 'string' },
    status: { type: { oneOf: ['open', 'done'] } },
    dueAt: { type: 'string', optional: true },
    note: { type: 'string', optional: true },
  },
  key: { PK: 'TASK#{taskId}', SK: 'TASK' },
  indexes: {
    // Open or done tasks by due date; tasks with no due date aren't listed.
    GSI1: { PK: 'DUE#{status}', SK: '{dueAt}#{taskId}', sparse: true },
    GSI2: { PK: 'OWNER#{owner}', SK: '{status}#{taskId}' },
  },
});

/** Shares the membership's key, as two entities might by mistake. */
export const lookalikeEntity = defineEntity('LOOKALIKE', {
  attributes: {
    groupId: { type: 'string' },
    userId: { type: 'string' },
    note: { type: 'string', optional: true },
  },
  key: { PK: 'GROUP#{groupId}', SK: 'MEMBER#{userId}' },
});

export const signInEntity = defineEntity('SIGN_IN', {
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
  key: { PK: 'SIGN_IN#{userId}', SK: 'SIGN_IN' },
  indexes: { GSI1: { PK: 'RANKED', SK: '{rank}', sparse: true } },
  queries: { ranked: { index: 'GSI1' } },
});

export const scoreEntity = defineEntity('SCORE', {
  attributes: { boardId: { type: 'string' }, points: { type: 'number' } },
  key: { PK: 'SCORE#{boardId}', SK: 'SCORE' },
  audit: false,
});

export const priceEntity = defineEntity('PRICE', {
  attributes: {
    symbol: { type: 'string' },
    date: { type: 'string' },
    close: { type: 'number' },
    source: { type: 'string', optional: true },
  },
  key: { PK: 'PRICES#{symbol}', SK: 'PRICE#{date}' },
  indexes: { GSI1: { PK: 'SOURCE#{source}', SK: '{date}#{symbol}', sparse: true } },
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

export const wideEntity = defineEntity('WIDE', {
  attributes: { wideId: { type: 'string' }, part: { type: 'number' }, text: { type: 'string' } },
  key: { PK: 'WIDE#{wideId}', SK: 'PART#{part}' },
  queries: { parts: { index: 'key', begins: 'PART#' } },
  audit: false,
});

export const eventEntity = defineEntity('EVENT', {
  attributes: {
    streamId: { type: 'string' },
    seq: { type: 'string' },
    day: { type: 'string' },
    kind: { type: 'string' },
  },
  key: { PK: 'EVENTS#{streamId}', SK: 'EVENT#{seq}' },
  // Many events share an index sort key.
  indexes: { GSI1: { PK: 'DAY#{day}', SK: 'KIND#{kind}' } },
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
