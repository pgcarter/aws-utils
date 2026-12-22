import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { describe, expect, it } from 'vitest';
import {
  createDynamoClient,
  defineEntity,
  type DynamoClient,
  opaque,
  type RowOf,
} from '../src/index.js';
import { type Actor, entities, getActor, membershipEntity, valuationEntity } from './fixtures';

const id = { type: 'string' } as const;
const key = { PK: 'X#{id}', SK: 'X' } as const;

describe('defineEntity', () => {
  it('returns a plain definition, with audit, indexes and sparse filled in', () => {
    expect(membershipEntity).toEqual({
      type: 'MEMBERSHIP',
      description: "A user's membership of a group, listed under the user in GSI1",
      audit: true,
      attributes: {
        groupId: { type: 'string' },
        userId: { type: 'string' },
        role: { type: { oneOf: ['owner', 'member'] } },
        note: { type: 'string', optional: true },
      },
      key: { PK: 'GROUP#{groupId}', SK: 'MEMBER#{userId}' },
      indexes: {
        GSI1: { PK: 'USER_GROUPS#{userId}', SK: 'GROUP#{groupId}', sparse: false },
      },
      queries: {
        members: { index: 'key', begins: 'MEMBER#' },
        forUser: { index: 'GSI1', begins: 'GROUP#' },
      },
    });
    expect(valuationEntity.audit).toBe(false);
    expect(valuationEntity.indexes.GSI1?.sparse).toBe(true);
    expect(defineEntity('PLAIN', { attributes: { id }, key })).toEqual({
      type: 'PLAIN',
      audit: true,
      attributes: { id },
      key,
      indexes: {},
      queries: {},
    });
  });

  it('rejects DB_METADATA as an entity type or a partition', () => {
    expect(() => defineEntity('DB_METADATA', { attributes: { id }, key })).toThrow(/reserved/);
    expect(() =>
      defineEntity('BAD', { attributes: { id }, key: { PK: 'DB_METADATA', SK: 'X' } }),
    ).toThrow(/DB_METADATA.*reserved/);
    expect(() =>
      defineEntity('BAD', {
        attributes: { id },
        key,
        indexes: { GSI2: { PK: 'DB_METADATA', SK: 'X' } },
      }),
    ).toThrow(/DB_METADATA.*reserved/);
  });

  it('accepts a partition that only starts with DB_METADATA', () => {
    const near = { PK: 'DB_METADATA#{id}', SK: 'X' } as const;
    expect(defineEntity('NEAR_MISS', { attributes: { id }, key: near }).key).toEqual(near);
  });

  it.each(['PK', 'SK', 'GSI1PK', 'GSI2SK', 'type', 'createdAt', 'modifiedBy'])(
    'rejects an attribute named %s, which the library manages',
    (name) => {
      const config = { attributes: { id, [name]: id }, key };
      expect(() => defineEntity('BAD', config as never)).toThrow(`"${name}"`);
    },
  );

  it('allows attributes named after audit fields when audit is off', () => {
    const own = defineEntity('OWN_AUDIT', {
      attributes: { id, createdAt: { type: 'number' } },
      key,
      audit: false,
    });
    expect(own.attributes.createdAt).toEqual({ type: 'number' });
  });

  describe('queries', () => {
    const define = (query: object, name = 'q', entity: object = {}) => () =>
      defineEntity('BAD', {
        attributes: {
          id,
          other: id,
          status: { type: { oneOf: ['open', 'done'] } },
          year: { type: 'number' },
          final: { type: 'boolean' },
          at: id,
        },
        key: { PK: 'X#{id}', SK: 'ITEM#{id}#{year}' },
        indexes: {
          GSI1: { PK: 'X', SK: '{status}#{id}' },
          GSI2: { PK: 'X', SK: '{final}' },
        },
        queries: { [name]: query },
        ...entity,
      } as never);

    it.each([
      { index: 'key' },
      { index: 'key', begins: 'IT' },
      { index: 'key', begins: 'ITEM#' },
      { index: 'key', begins: 'ITEM#{id}' },
      { index: 'key', begins: 'ITEM#{id}#20' },
      { index: 'key', begins: 'ITEM#a literal id#' },
      { index: 'key', begins: 'ITEM#{other}' },
      { index: 'key', equals: 'ITEM#{id}#{year}' },
      { index: 'key', equals: 'ITEM#{id}#2026' },
      { index: 'key', between: ['ITEM#', 'ITEM#{id}#{year}'] },
      { index: 'key', between: ['A', 'Z'] },
      { index: 'key', between: ['ITEM#{id}#{year}', 'ITEM~'] },
      { index: 'GSI1', begins: 'open#' },
      { index: 'GSI1', begins: 'd' },
      { index: 'GSI1', begins: '{status}#' },
      { index: 'GSI1', between: ['open#', 'open#~'] },
      { index: 'GSI2', equals: 'true' },
      { index: 'GSI2', equals: '{final}' },
    ])('allows %j', (query) => {
      expect(define(query)).not.toThrow();
    });

    it.each([
      { index: 'key', begins: 'ITEMS#' },
      { index: 'key', begins: 'item#' },
      { index: 'key', begins: 'X#{id}' },
      { index: 'key', begins: 'ITEM#{id}#x' },
      { index: 'key', equals: 'ITEM#' },
      { index: 'key', equals: 'ITEM#{id}' },
      { index: 'key', equals: 'ITEM#{id}#{year}#x' },
      { index: 'key', between: ['A', 'B'] },
      { index: 'key', between: ['ITEM~', 'Z'] },
      { index: 'key', between: ['A', 'ITEM#'] },
      { index: 'GSI1', begins: 'opne#' },
      { index: 'GSI1', equals: 'open' },
      { index: 'GSI1', begins: '{year}#' },
      { index: 'GSI1', between: ['p', 'z'] },
      { index: 'GSI1', between: ['e', 'n'] },
      { index: 'key', between: ['ITEM#{id}#f', 'ITEM#{id}#z'] },
      { index: 'GSI2', begins: 'yes' },
    ])('rejects %j, which can never match', (query) => {
      expect(define(query)).toThrow(/^defineEntity: query "q" can never match .* \(in BAD\)$/);
    });

    // A parameter needn't equal the stored value, unless the partition fixes it.
    it.each([
      { between: ['TXN#', 'TXN#{at}'] },
      { between: ['TXN#{at}~', 'TXN#~'] },
      { between: ['TXN#{at}', 'TXN#{at}~'] },
      { begins: 'TXN#{at}T' },
      { begins: 'TXN#{at}#{id}#' },
      { equals: 'TXN#{at}' },
    ])('allows %j where the attribute varies within the partition', (query) => {
      const key = { PK: 'P#{other}', SK: 'TXN#{at}#{id}' };
      expect(define({ index: 'key', ...query }, 'q', { key })).not.toThrow();
    });

    it('checks a sort key with many possible values quickly', () => {
      const flags = Array.from({ length: 30 }, (_, i) => `f${i}`);
      const entity = {
        attributes: { id, ...Object.fromEntries(flags.map((name) => [name, { type: 'boolean' }])) },
        key: { PK: 'X#{id}', SK: flags.map((name) => `{${name}}`).join('#') },
        indexes: {},
      };
      expect(define({ index: 'key', between: ['false', 'true'] }, 'q', entity)).not.toThrow();
      expect(define({ index: 'key', between: ['g', 's'] }, 'q', entity)).toThrow('can never match');
    });

    it('rejects a bad index, name or combination of conditions', () => {
      expect(define({ index: 'GSI3' })).toThrow('query "q" uses GSI3, which isn\'t one of its indexes');
      expect(define({ index: 'key', begins: '' })).toThrow('query "q" has an empty condition');
      expect(define({ index: 'key', begins: 'ITEM#', equals: 'ITEM#{id}#1' })).toThrow(
        'query "q" has more than one condition',
      );
      for (const name of ['create', 'upsert', 'update', 'delete', 'get']) {
        expect(define({ index: 'key' }, name)).toThrow(`query "${name}" has the name of an operation`);
      }
    });
  });

  it('rejects an entity named transact', () => {
    const transact = defineEntity('PLAIN', { attributes: { id }, key });
    const create = () =>
      createDynamoClient({
        tableName: 't',
        // @ts-expect-error - `transact` is reserved for the client's own method
        entities: { transact },
        client: new DynamoDBClient({ region: 'local' }),
        getActor,
      });
    expect(create).toThrow(/transact/);
  });
});

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

function _rowTypesAreInferred(client: DynamoClient<typeof entities, Actor>) {
  type Row<K extends keyof typeof entities> = Parameters<(typeof client)[K]['create']>[0];
  const membership: Equal<
    Row<'Membership'>,
    { groupId: string; userId: string; role: 'owner' | 'member'; note?: string }
  > = true;
  const valuation: Equal<
    Row<'Valuation'>,
    {
      portfolioId: string;
      year: number;
      final: boolean;
      holdings: { symbol: string; units: number }[];
      archivedAt?: string;
    }
  > = true;
  const direct: Equal<RowOf<{ n: { type: { oneOf: readonly [1, 2] } } }>, { n: 1 | 2 }> = true;
  void [membership, valuation, direct];
}
void _rowTypesAreInferred;

async function _operationsAreStrictlyTyped(client: DynamoClient<typeof entities, Actor>) {
  // @ts-expect-error - role is required
  void client.Membership.create({ groupId: 'g', userId: 'u' });
  // @ts-expect-error - 'admin' is not a role
  void client.Membership.create({ groupId: 'g', userId: 'u', role: 'admin' });
  // @ts-expect-error - keys are built by the client
  void client.Membership.create({ groupId: 'g', userId: 'u', role: 'owner', PK: 'x' });
  // @ts-expect-error - userId is part of the key
  void client.Membership.get({ groupId: 'g' });
  // @ts-expect-error - role is not part of the key
  void client.Membership.get({ groupId: 'g', userId: 'u', role: 'owner' });
  // @ts-expect-error - year is a number
  void client.Valuation.get({ portfolioId: 'p', year: '2026' });

  const membership = await client.Membership.get({ groupId: 'g', userId: 'u' });
  const type: 'MEMBERSHIP' | undefined = membership?.type;
  const actor: Actor | undefined = membership?.createdBy;
  const valuation = await client.Valuation.get({ portfolioId: 'p', year: 2026 });
  // @ts-expect-error - audit is off for valuations
  void valuation?.createdAt;
  void [type, actor];
}
void _operationsAreStrictlyTyped;

function _templatesAreChecked() {
  const attributes = {
    id,
    note: { type: 'string', optional: true },
    tags: { type: opaque<string[]>('string[]') },
    size: { type: { oneOf: ['s', 'm'] } },
  } as const;
  defineEntity('OK', { attributes, key: { PK: 'X#{id}', SK: '{size}' } });
  // @ts-expect-error - 'idd' is not an attribute
  defineEntity('BAD', { attributes, key: { PK: 'X#{idd}', SK: 'X' } });
  // @ts-expect-error - 'note' is optional
  defineEntity('BAD', { attributes, key: { PK: 'X', SK: '{note}' } });
  // @ts-expect-error - 'tags' is opaque
  defineEntity('BAD', { attributes, key: { PK: 'X', SK: '{tags}' } });
  // @ts-expect-error - the placeholder is never closed
  defineEntity('BAD', { attributes, key: { PK: 'X#{id', SK: 'X' } });

  defineEntity('OK', { attributes, key, indexes: { GSI1: { PK: 'N', SK: '{note}', sparse: true } } });
  // @ts-expect-error - 'note' is optional, so the index must be sparse
  defineEntity('BAD', { attributes, key, indexes: { GSI1: { PK: 'N', SK: '{note}' } } });
  // @ts-expect-error - 'tags' is opaque, even in a sparse index
  defineEntity('BAD', { attributes, key, indexes: { GSI1: { PK: 'N', SK: '{tags}', sparse: true } } });
  // @ts-expect-error - 'nope' is not an attribute
  defineEntity('BAD', { attributes, key, indexes: { GSI1: { PK: 'N', SK: '{nope}', sparse: true } } });
  // @ts-expect-error - there is no GSI3
  defineEntity('BAD', { attributes, key, indexes: { GSI3: { PK: 'N', SK: '{id}' } } });
}
void _templatesAreChecked;

function _queriesAreChecked() {
  const base = {
    attributes: { id, note: { type: 'string', optional: true }, tags: { type: opaque<string[]>('string[]') } },
    key: { PK: 'X#{id}', SK: 'ITEM#{id}' },
  } as const;
  const indexes = { GSI1: { PK: 'N', SK: '{note}', sparse: true } } as const;
  defineEntity('OK', { ...base, indexes, queries: { q: { index: 'GSI1', begins: '{note}' } } });
  // @ts-expect-error - the entity has no GSI2
  defineEntity('BAD', { ...base, indexes, queries: { q: { index: 'GSI2' } } });
  // @ts-expect-error - the entity has no indexes
  defineEntity('BAD', { ...base, queries: { q: { index: 'GSI1' } } });
  // @ts-expect-error - 'nope' is not an attribute
  defineEntity('BAD', { ...base, queries: { q: { index: 'key', begins: 'ITEM#{nope}' } } });
  // @ts-expect-error - 'nope' is not an attribute
  defineEntity('BAD', { ...base, queries: { q: { index: 'key', equals: 'ITEM#{nope}' } } });
  // @ts-expect-error - 'nope' is not an attribute
  defineEntity('BAD', { ...base, queries: { q: { index: 'key', between: ['ITEM#', 'ITEM#{nope}'] } } });
  // @ts-expect-error - 'tags' is opaque
  defineEntity('BAD', { ...base, queries: { q: { index: 'key', begins: 'ITEM#{tags}' } } });
  // @ts-expect-error - only one condition is allowed
  defineEntity('BAD', { ...base, queries: { q: { index: 'key', begins: 'I', equals: 'ITEM#{id}' } } });
  // @ts-expect-error - a misspelled option would otherwise be ignored
  defineEntity('BAD', { ...base, queries: { q: { index: 'key', begin: 'ITEM#' } } });
  // @ts-expect-error - every entity has a get already
  defineEntity('BAD', { ...base, queries: { get: { index: 'key' } } });
}
void _queriesAreChecked;

function _reservedAndUnknownNamesAreRejected() {
  // @ts-expect-error - PK is managed by the library
  defineEntity('BAD', { attributes: { id, PK: id }, key });
  // @ts-expect-error - createdAt is managed by the library while audit is on
  defineEntity('BAD', { attributes: { id, createdAt: id }, key });
  defineEntity('OK', { attributes: { id, createdAt: id }, key, audit: false });
  // @ts-expect-error - entity types are upper case
  defineEntity('bad', { attributes: { id }, key });
  // @ts-expect-error - a misspelled option would otherwise be ignored
  defineEntity('BAD', { attributes: { id }, key, indexs: { GSI1: { PK: 'N', SK: '{id}' } } });
}
void _reservedAndUnknownNamesAreRejected;

function _widenedConfigsAreNotTrusted(isAudited: boolean) {
  const widenedKey = { PK: 'X#{nope}', SK: 'X' };
  // @ts-expect-error - a template must be a literal, or its placeholders can't be checked
  defineEntity('BAD', { attributes: { id }, key: widenedKey });

  const note = { type: 'string' as const, optional: true };
  // @ts-expect-error - 'note' may be optional
  defineEntity('BAD', { attributes: { id, note }, key: { PK: 'X#{id}', SK: '{note}' } });
  const noted = defineEntity('OK', { attributes: { id, note }, key });
  const row: Equal<NonNullable<typeof noted.__row>, { id: string; note?: string }> = true;

  const maybeAudited = defineEntity('OK', { attributes: { id }, key, audit: isAudited });
  const client = createDynamoClient({ tableName: 't', entities: { maybeAudited }, getActor });
  // @ts-expect-error - audit may be off
  void client.maybeAudited.get({ id: 'x' }).then((stored) => stored?.createdAt);
  void row;
}
void _widenedConfigsAreNotTrusted;
