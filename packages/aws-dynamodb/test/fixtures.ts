import { defineEntity, type EntityAttrs } from '../src';

export type Actor = { id: string };

export const TEST_ACTOR: Actor = { id: 'tester' };

export const getActor = (): Actor => TEST_ACTOR;

type UserAttrs = {
  name: string;
  email: string;
};

export const userEntity = defineEntity<UserAttrs>()('USER', {
  keys: { PK: 'USER#{_userId}', SK: 'USER#{_userId}' },
  indexes: { GSI1: { PK: 'USERS', SK: '{_lowerName}', sparse: true } },
});

type CacheAttrs = {
  value: string;
};

export const cacheEntity = defineEntity<CacheAttrs>()('CACHE', {
  keys: { PK: 'CACHE#{_key}', SK: 'CACHE#{_key}' },
  audit: false,
});

export const entities = { user: userEntity, cache: cacheEntity };

type UserItem = EntityAttrs<typeof userEntity>;

export const makeUser = (overrides: Partial<UserItem> = {}): UserItem => {
  const id = overrides.PK ?? `USER#${Math.random().toString(36).slice(2, 10)}`;
  const name = overrides.name ?? 'Alice';
  return {
    PK: id,
    SK: id,
    GSI1PK: 'USERS',
    GSI1SK: name.toLowerCase(),
    name,
    email: `${name.toLowerCase()}@example.com`,
    ...overrides,
  };
};
