import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDynamoClient, defineEntity, type DynamoClient } from '../src';
import { type Actor, getActor, TEST_ACTOR } from './fixtures';

const endpoint = process.env.DYNAMODB_TEST_ENDPOINT!;
const tableName = process.env.DYNAMODB_TEST_TABLE!;

type PortfolioAttrs = {
  userId: string;
  portfolioId: string;
  name: string;
};

const portfolioEntity = defineEntity<PortfolioAttrs>()('PORTFOLIO', {
  keys: { PK: 'TUSER#{userId}', SK: 'PORTFOLIO#{portfolioId}' },
  indexes: { GSI1: { PK: 'TPORTFOLIOS', SK: 'PORTFOLIO#{portfolioId}', sparse: true } },
  description: 'A user-owned portfolio of transactions',
});

type PriceAttrs = { code: string; day: number; close: number };

const priceEntity = defineEntity<PriceAttrs>()('PRICE', {
  keys: { PK: ['LISTING#{code}', 'ETP#{code}'], SK: 'DAY#{day:number}' },
  audit: false,
});

type ProfileAttrs = { userId: string };

const profileEntity = defineEntity<ProfileAttrs>()('PROFILE', {
  keys: { PK: 'PROFILE#{userId}', SK: 'PROFILE' },
  indexes: { GSI1: { PK: 'TPROFILES', SK: 'USER#{userId}' } },
});

const entities = { portfolio: portfolioEntity, price: priceEntity, profile: profileEntity };

let rawClient: DynamoDBClient;
let db: DynamoClient<typeof entities, Actor>;

beforeAll(() => {
  rawClient = new DynamoDBClient({
    endpoint,
    region: 'local',
    credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
  });
  db = createDynamoClient({ tableName, entities, client: rawClient, getActor });
});

afterAll(() => {
  rawClient.destroy();
});

describe('template-based defineEntity', () => {
  it('round-trips an entity through put and get', async () => {
    const created = await db.portfolio.put({
      PK: 'TUSER#u1',
      SK: 'PORTFOLIO#p1',
      userId: 'u1',
      portfolioId: 'p1',
      name: 'Main',
    });
    expect(created).toMatchObject({ type: 'PORTFOLIO', name: 'Main', createdBy: TEST_ACTOR });

    const fetched = await db.portfolio.get({ PK: 'TUSER#u1', SK: 'PORTFOLIO#p1' });
    expect(fetched).toEqual(created);
  });

  it('round-trips an entity with a union PK and a numeric SK placeholder', async () => {
    const item = {
      PK: 'ETP#VAS',
      SK: 'DAY#20260101',
      code: 'VAS',
      day: 20260101,
      close: 1,
    } as const;
    await db.price.put(item);
    expect(await db.price.get({ PK: 'ETP#VAS', SK: 'DAY#20260101' })).toEqual({
      ...item,
      type: 'PRICE',
    });
  });

  it('queries a sparse index, then drops an item from it by removing its index keys', async () => {
    await db.portfolio.put({
      PK: 'TUSER#u2',
      SK: 'PORTFOLIO#p2',
      GSI1PK: 'TPORTFOLIOS',
      GSI1SK: 'PORTFOLIO#p2',
      userId: 'u2',
      portfolioId: 'p2',
      name: 'Indexed',
    });
    const found = await db.portfolio.pagedQuery({ index: 'GSI1', pk: 'TPORTFOLIOS' });
    expect(found.map((p) => p.portfolioId)).toEqual(['p2']);

    await db.portfolio.update({ PK: 'TUSER#u2', SK: 'PORTFOLIO#p2' }, {}, ['GSI1PK', 'GSI1SK']);
    expect(await db.portfolio.pagedQuery({ index: 'GSI1', pk: 'TPORTFOLIOS' })).toEqual([]);
  });

  it('upserts and deletes an entity with required index keys', async () => {
    const key = { PK: 'PROFILE#u3', SK: 'PROFILE' } as const;
    await db.profile.upsert(key, { GSI1PK: 'TPROFILES', GSI1SK: 'USER#u3', userId: 'u3' });
    expect(await db.profile.pagedQuery({ index: 'GSI1', pk: 'TPROFILES' })).toMatchObject([
      { userId: 'u3', type: 'PROFILE' },
    ]);
    expect(await db.profile.delete(key, { strict: true })).toMatchObject({ userId: 'u3' });
    expect(await db.profile.get(key)).toBeUndefined();
  });

  it('exposes its templates, sparse flags, audit flag and description at runtime', () => {
    expect(portfolioEntity).toMatchObject({
      type: 'PORTFOLIO',
      keys: { PK: 'TUSER#{userId}', SK: 'PORTFOLIO#{portfolioId}' },
      indexes: { GSI1: { PK: 'TPORTFOLIOS', SK: 'PORTFOLIO#{portfolioId}', sparse: true } },
      audit: true,
      description: 'A user-owned portfolio of transactions',
    });
    expect(profileEntity.indexes).toEqual({
      GSI1: { PK: 'TPROFILES', SK: 'USER#{userId}', sparse: false },
    });
    expect(priceEntity).toMatchObject({
      keys: { PK: ['LISTING#{code}', 'ETP#{code}'], SK: 'DAY#{day:number}' },
      indexes: {},
      audit: false,
    });
    expect(priceEntity.description).toBeUndefined();

    const sparse: true = portfolioEntity.indexes.GSI1.sparse;
    const pk: 'TPROFILES' = profileEntity.indexes.GSI1.PK;
    void [sparse, pk];
  });

  it('throws when given the reserved DB_METADATA entity type', () => {
    expect(() =>
      defineEntity<ProfileAttrs>()('DB_METADATA', { keys: { PK: 'X', SK: 'Y' } }),
    ).toThrow(/reserved/);
  });

  // syncMetadata deletes stale items in the DB_METADATA partition, so no
  // entity may write there.
  it.each([
    ['keys.PK', { keys: { PK: 'DB_METADATA', SK: 'Y' } }],
    ['an element of a keys.PK array', { keys: { PK: ['X#{userId}', 'DB_METADATA'], SK: 'Y' } }],
    ['an index PK', { keys: { PK: 'X', SK: 'Y' }, indexes: { GSI2: { PK: 'DB_METADATA', SK: 'Y' } } }],
  ] as const)('throws when %s is the reserved DB_METADATA partition', (_where, config) => {
    expect(() => defineEntity<ProfileAttrs>()('RESERVED_PK', config)).toThrow(
      /DB_METADATA.*reserved/,
    );
  });

  it('accepts a PK that merely contains DB_METADATA', () => {
    expect(() =>
      defineEntity<ProfileAttrs>()('NEAR_MISS', { keys: { PK: 'DB_METADATA#{userId}', SK: 'Y' } }),
    ).not.toThrow();
  });
});

function _typeParameterFormIsGone() {
  // @ts-expect-error - defineEntity takes only the attribute type, then (type, config)
  defineEntity<'LEGACY', { PK: string; SK: string }>('LEGACY');
}

function _keysAreInferredFromTemplates(client: typeof db) {
  void client.portfolio.get({ PK: 'TUSER#u1', SK: 'PORTFOLIO#p1' });
  // @ts-expect-error - 'USER#u1' does not match `TUSER#${string}`
  void client.portfolio.get({ PK: 'USER#u1', SK: 'PORTFOLIO#p1' });
}
void _keysAreInferredFromTemplates;

function _numericPlaceholderInfersNumber(client: typeof db) {
  void client.price.get({ PK: 'LISTING#VAS', SK: 'DAY#20260101' });
  // @ts-expect-error - 'abc' is not a number
  void client.price.get({ PK: 'LISTING#VAS', SK: 'DAY#abc' });
}
void _numericPlaceholderInfersNumber;

function _arrayTemplateInfersUnion(client: typeof db) {
  void client.price.pagedQuery({ pk: 'LISTING#VAS' });
  void client.price.pagedQuery({ pk: 'ETP#VAS' });
  // @ts-expect-error - 'STOCK#' matches neither template
  void client.price.pagedQuery({ pk: 'STOCK#VAS' });
}
void _arrayTemplateInfersUnion;

function _constantTemplateInfersLiteral(client: typeof db) {
  const sk: 'PROFILE' = null as unknown as Parameters<typeof client.profile.get>[0]['SK'];
  void sk;
  // @ts-expect-error - SK is the literal 'PROFILE'
  void client.profile.get({ PK: 'PROFILE#u1', SK: 'PROFILES' });
}
void _constantTemplateInfersLiteral;

function _placeholdersMustNameAttributes() {
  defineEntity<PortfolioAttrs>()('PORTFOLIO', {
    // @ts-expect-error - 'usrId' is not an attribute of PortfolioAttrs
    keys: { PK: 'USER#{usrId}', SK: 'PORTFOLIO#{portfolioId}' },
  });
  defineEntity<PortfolioAttrs>()('PORTFOLIO', {
    // @ts-expect-error - 'nope' is not an attribute, even in an array template
    keys: { PK: ['USER#{userId}', 'X#{nope:number}'], SK: 'S' },
  });
  // A `_`-prefixed placeholder is label-only and need not be an attribute.
  defineEntity<PortfolioAttrs>()('SESSION', {
    keys: { PK: 'USER#{userId}', SK: 'SESSION#{_sessionId}' },
  });
}
void _placeholdersMustNameAttributes;

function _sparseIndexKeysAreOptional(client: typeof db) {
  // Sparse: GSI1 keys may be omitted.
  void client.portfolio.put({
    PK: 'TUSER#u',
    SK: 'PORTFOLIO#p',
    userId: 'u',
    portfolioId: 'p',
    name: 'n',
  });
  void client.portfolio.put({
    PK: 'TUSER#u',
    SK: 'PORTFOLIO#p',
    // @ts-expect-error - GSI1PK must match 'TPORTFOLIOS'
    GSI1PK: 'X',
    userId: 'u',
    portfolioId: 'p',
    name: 'n',
  });
  // @ts-expect-error - GSI1PK must match 'TPORTFOLIOS'
  void client.portfolio.pagedQuery({ index: 'GSI1', pk: 'PORTFOLIOS' });
  // @ts-expect-error - GSI2 is not an index of this entity
  void client.portfolio.pagedQuery({ index: 'GSI2', pk: 'TPORTFOLIOS' });
}
void _sparseIndexKeysAreOptional;

function _nonSparseIndexKeysAreRequired(client: typeof db) {
  const key = { PK: 'PROFILE#u', SK: 'PROFILE' } as const;
  // @ts-expect-error - GSI1PK and GSI1SK are required on a non-sparse index
  void client.profile.put({ ...key, userId: 'u' });
  // @ts-expect-error - GSI1SK is required on a non-sparse index
  void client.profile.upsert(key, { GSI1PK: 'TPROFILES', userId: 'u' });
  // @ts-expect-error - required index keys cannot be removed
  void client.profile.update(key, {}, ['GSI1PK']);
  void client.profile.update(key, { GSI1SK: 'USER#v' });
  // @ts-expect-error - GSI1SK must match `USER#${string}`
  void client.profile.update(key, { GSI1SK: 'v' });
}
void _nonSparseIndexKeysAreRequired;

function _indexPlaceholdersMustNameAttributes() {
  defineEntity<PortfolioAttrs>()('PORTFOLIO', {
    keys: { PK: 'USER#{userId}', SK: 'P' },
    // @ts-expect-error - 'portfolio' is not an attribute of PortfolioAttrs
    indexes: { GSI1: { PK: 'PORTFOLIOS', SK: 'PORTFOLIO#{portfolio}' } },
  });
}
void _indexPlaceholdersMustNameAttributes;

function _clientMethodsStayStrictlyTyped(client: typeof db) {
  const bad = { PK: 'USER#u', SK: 'PORTFOLIO#p' } as const;
  // @ts-expect-error - key does not match the PK template
  void client.portfolio.delete(bad);
  // @ts-expect-error - key does not match the PK template
  void client.portfolio.update(bad, { name: 'n' });
  // @ts-expect-error - key does not match the PK template
  void client.portfolio.upsert(bad, { userId: 'u', portfolioId: 'p', name: 'n' });
  void client.portfolio.put({
    PK: 'TUSER#u',
    SK: 'PORTFOLIO#p',
    userId: 'u',
    portfolioId: 'p',
    name: 'n',
    // @ts-expect-error - createdAt is reserved by audit
    createdAt: 'x',
  });
  void client.price.put({
    PK: 'ETP#A',
    SK: 'DAY#1',
    code: 'A',
    day: 1,
    close: 1,
    // @ts-expect-error - price declares no indexes, so no GSI1PK
    GSI1PK: 'oops',
  });
}
void _clientMethodsStayStrictlyTyped;
