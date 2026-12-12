import {
  createDynamoClient,
  defineEntity,
  type DynamoClient,
  type EntityAttrs,
} from '@bm8/aws-dynamodb';

export type Actor = { id: string };

export const TEST_ACTOR: Actor = { id: 'tester' };

export const getActor = (): Actor => TEST_ACTOR;

type UserAttrs = {
  name: string;
  email: string;
  status?: string;
  okMark?: string;
  afterMark?: string;
};

export const userEntity = defineEntity<UserAttrs>()('USER', {
  keys: { PK: 'USER#{_userId}', SK: 'USER#{_userId}' },
  indexes: { GSI1: { PK: 'USERS', SK: '{_lowerName}', sparse: true } },
});

export type UserItem = EntityAttrs<typeof userEntity>;

export const entities = { user: userEntity };

export type AppClient = DynamoClient<typeof entities, Actor>;

export const makeUserClient = (
  tableName: string,
  client: import('@aws-sdk/client-dynamodb').DynamoDBClient,
): AppClient => createDynamoClient({ tableName, entities, client, getActor });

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
