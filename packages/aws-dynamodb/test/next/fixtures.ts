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

export const entities = { Membership: membershipEntity, Valuation: valuationEntity };
