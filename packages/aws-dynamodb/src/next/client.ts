import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { buildUpdateExpression } from '../updateExpression.js';
import type { AuditFields, EntityDefinition, KeyTemplates } from './definition.js';

/** An item as stored: its attributes, its entity type and any audit fields. */
export type StoredRow<D, Actor extends object> =
  D extends EntityDefinition<infer Type, infer Row, string, infer Audit>
    ? Row & { type: Type } & (Audit extends true ? AuditFields<Actor> : unknown)
    : never;

type Row<D> = D extends EntityDefinition<string, infer R> ? R : never;

type Key<D> =
  D extends EntityDefinition<string, infer R, infer K> ? Pick<R, K & keyof R> : never;

export interface EntityOperations<D extends EntityDefinition, Actor extends object> {
  /** Writes a new item. Fails if one already exists at the same key. */
  create: (row: Row<D>) => Promise<StoredRow<D, Actor>>;
  get: (
    key: Key<D>,
    options?: { consistent?: boolean },
  ) => Promise<StoredRow<D, Actor> | undefined>;
}

export type Entities = Record<string, EntityDefinition>;

export type DynamoClient<E extends Entities, Actor extends object> = {
  [K in keyof E]: EntityOperations<E[K], Actor>;
};

export interface CreateDynamoClientOptions<E extends Entities, Actor extends object> {
  tableName: string;
  /** Names become the client's properties. `transact` is reserved. */
  entities: E & { transact?: never };
  getActor: () => Actor | Promise<Actor>;
  client?: DynamoDBClient;
}

type Values = Record<string, unknown>;

const PLACEHOLDER = /\{([^}]*)\}/g;

const placeholders = ({ PK, SK }: KeyTemplates): string[] =>
  [...`${PK}${SK}`.matchAll(PLACEHOLDER)].map((match) => match[1]!);

const isAbsent = (value: unknown): value is null | undefined => value === undefined || value === null;

/** Builds a table or index key, throwing if an attribute it needs is missing or empty. */
const fillKey = (entity: EntityDefinition, { PK, SK }: KeyTemplates, values: Values) => {
  const fill = (template: string) =>
    template.replace(PLACEHOLDER, (_, name: string) => {
      const value = values[name];
      if (isAbsent(value) || value === '') {
        throw new Error(`${entity.type}: key attribute "${name}" is missing or empty`);
      }
      return String(value);
    });
  return { PK: fill(PK), SK: fill(SK) };
};

/** Drops anything the entity doesn't declare, including what the library manages. */
const declaredAttributes = (entity: EntityDefinition, row: Values): Values =>
  Object.fromEntries(Object.entries(row).filter(([name]) => Object.hasOwn(entity.attributes, name)));

/** Every index's keys, leaving out a sparse index the item has too few attributes for. */
const indexKeys = (entity: EntityDefinition, row: Values): Values =>
  Object.fromEntries(
    Object.entries(entity.indexes).flatMap(([index, templates]) => {
      if (templates.sparse && placeholders(templates).some((name) => isAbsent(row[name]))) {
        return [];
      }
      const { PK, SK } = fillKey(entity, templates, row);
      return [
        [`${index}PK`, PK],
        [`${index}SK`, SK],
      ];
    }),
  );

export const createDynamoClient = <E extends Entities, Actor extends object>({
  tableName,
  entities,
  client,
  getActor,
}: CreateDynamoClientOptions<E, Actor>): DynamoClient<E, Actor> => {
  if ('transact' in entities) {
    throw new Error("createDynamoClient: 'transact' is reserved, so no entity can use that name");
  }
  const doc = DynamoDBDocumentClient.from(client ?? new DynamoDBClient({}));

  const operationsFor = (entity: EntityDefinition) => ({
    create: async (row: Values) => {
      const Key = fillKey(entity, entity.key, row);
      const item = {
        ...declaredAttributes(entity, row),
        ...indexKeys(entity, row),
        type: entity.type,
      };
      const audit = entity.audit
        ? { actor: await getActor(), now: new Date().toISOString() }
        : undefined;
      const { Attributes } = await doc.send(
        new UpdateCommand({
          TableName: tableName,
          Key,
          ConditionExpression: 'attribute_not_exists(PK)',
          ...buildUpdateExpression(item, undefined, audit),
          ReturnValues: 'ALL_NEW',
        }),
      );
      return Attributes;
    },
    get: async (key: Values, { consistent }: { consistent?: boolean } = {}) => {
      const { Item } = await doc.send(
        new GetCommand({
          TableName: tableName,
          Key: fillKey(entity, entity.key, key),
          ConsistentRead: consistent,
        }),
      );
      return Item;
    },
  });

  return Object.fromEntries(
    Object.entries(entities).map(([name, entity]) => [name, operationsFor(entity)]),
  ) as unknown as DynamoClient<E, Actor>;
};
