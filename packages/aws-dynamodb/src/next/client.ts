import { ConditionalCheckFailedException, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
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

/** Any attributes but the key's, which can't change: that takes a delete and a create. */
type Patch<D> =
  D extends EntityDefinition<string, infer R, infer K>
    ? Partial<Omit<R, K>> & { [Name in K]?: never }
    : never;

type OptionalKeys<T> = { [K in keyof T]-?: object extends Pick<T, K> ? K : never }[keyof T];

/** Attributes to delete from an item. Only optional ones can be. */
type Remove<D> = readonly OptionalKeys<Row<D>>[];

export interface EntityOperations<D extends EntityDefinition, Actor extends object> {
  /** Writes a new item. Fails if one already exists at the same key. */
  create: (row: Row<D>) => Promise<StoredRow<D, Actor>>;
  /** Creates the item, or merges into the one there: omitted attributes are left alone. */
  upsert: (row: Row<D>, options?: { remove?: Remove<D> }) => Promise<StoredRow<D, Actor>>;
  /** Changes an existing item. Fails if there isn't one at that key. */
  update: (
    key: Key<D>,
    patch: Patch<D>,
    options?: { remove?: Remove<D> },
  ) => Promise<StoredRow<D, Actor>>;
  /**
   * Deletes an item and returns it, or `undefined` if there wasn't one. With
   * `strict` a missing item is an error. An item of another entity type is
   * never deleted: that always fails.
   */
  delete: {
    (key: Key<D>, options: { strict: true }): Promise<StoredRow<D, Actor>>;
    (key: Key<D>, options?: { strict?: boolean }): Promise<StoredRow<D, Actor> | undefined>;
  };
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

/**
 * What a write to an item that may already exist does to its index keys.
 *
 * The stored item isn't read, so an index's keys can only be rebuilt from the
 * write itself. A write that changes some of the attributes they're built from
 * but not all is refused, because the keys would no longer match the item.
 */
const indexChanges = (
  entity: EntityDefinition,
  { key, written, removed }: { key: Values; written: Values; removed: readonly string[] },
) => {
  const keyNames = placeholders(entity.key);
  // Only the key itself can be trusted: `key` may be a stored row that is out of date.
  const known = { ...written, ...Object.fromEntries(keyNames.map((name) => [name, key[name]])) };
  const set: Values = {};
  const remove: string[] = [];
  for (const [index, templates] of Object.entries(entity.indexes)) {
    const needed = placeholders(templates);
    const missing = needed.find((name) => isAbsent(known[name]));
    if (needed.some((name) => removed.includes(name))) {
      remove.push(`${index}PK`, `${index}SK`);
    } else if (missing === undefined) {
      const { PK, SK } = fillKey(entity, templates, known);
      Object.assign(set, { [`${index}PK`]: PK, [`${index}SK`]: SK });
    } else {
      const changed = needed.find((name) => !keyNames.includes(name) && !isAbsent(written[name]));
      if (changed) {
        const hint = templates.sparse
          ? `. If the item has no "${missing}", pass remove: ["${missing}"]`
          : '';
        throw new Error(
          `${entity.type}: writing "${changed}" also needs "${missing}", to rebuild the keys of ${index}${hint}`,
        );
      }
    }
  }
  return { set, remove };
};

/** DynamoDB rejects empty expressions, so a write with nothing to change sends none. */
const updateExpression = (...args: Parameters<typeof buildUpdateExpression>) => {
  const expression = buildUpdateExpression(...args);
  return expression.UpdateExpression === '' ? {} : expression;
};

const assertKeyUnchanged = (entity: EntityDefinition, key: Values, patch: Values) => {
  const changed = placeholders(entity.key).find(
    (name) => patch[name] !== undefined && patch[name] !== key[name],
  );
  if (changed) {
    throw new Error(`${entity.type}: key attribute "${changed}" can't be changed`);
  }
};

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

  /** Sets and removes attributes on one item, stamping any audit fields. */
  const write = async (
    entity: EntityDefinition,
    {
      Key,
      set,
      remove,
      condition,
    }: {
      Key: { PK: string; SK: string };
      set: Values;
      remove?: readonly string[];
      condition?: string;
    },
  ) => {
    const audit = entity.audit
      ? { actor: await getActor(), now: new Date().toISOString() }
      : undefined;
    const { Attributes } = await doc.send(
      new UpdateCommand({
        TableName: tableName,
        Key,
        ConditionExpression: condition,
        ...updateExpression(set, remove, audit),
        ReturnValues: 'ALL_NEW',
      }),
    );
    return Attributes;
  };

  /** Writes to an item that may already exist, keeping its index keys in step. */
  const merge = async (
    entity: EntityDefinition,
    key: Values,
    attributes: Values,
    {
      remove = [],
      set,
      condition,
    }: { remove?: readonly string[]; set?: Values; condition?: string },
  ) => {
    const Key = fillKey(entity, entity.key, key);
    const written = declaredAttributes(entity, attributes);
    const indexes = indexChanges(entity, { key, written, removed: remove });
    return write(entity, {
      Key,
      set: { ...written, ...indexes.set, ...set },
      remove: [...remove, ...indexes.remove],
      condition,
    });
  };

  const operationsFor = (entity: EntityDefinition) => ({
    create: async (row: Values) =>
      write(entity, {
        Key: fillKey(entity, entity.key, row),
        set: { ...declaredAttributes(entity, row), ...indexKeys(entity, row), type: entity.type },
        condition: 'attribute_not_exists(PK)',
      }),
    upsert: async (row: Values, options: { remove?: readonly string[] } = {}) =>
      merge(entity, row, row, { ...options, set: { type: entity.type } }),
    update: async (
      key: Values,
      patch: Values,
      options: { remove?: readonly string[] } = {},
    ) => {
      assertKeyUnchanged(entity, key, patch);
      return merge(entity, key, patch, { ...options, condition: 'attribute_exists(PK)' });
    },
    delete: async (key: Values, { strict = false }: { strict?: boolean } = {}) => {
      const Key = fillKey(entity, entity.key, key);
      try {
        const { Attributes } = await doc.send(
          new DeleteCommand({
            TableName: tableName,
            Key,
            ConditionExpression: '#type = :type',
            ExpressionAttributeNames: { '#type': 'type' },
            ExpressionAttributeValues: { ':type': entity.type },
            ReturnValues: 'ALL_OLD',
            ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
          }),
        );
        return Attributes;
      } catch (error) {
        // The failed condition returns the item, if there is one: it's another entity type's.
        const isMissing = error instanceof ConditionalCheckFailedException && !error.Item;
        if (isMissing && !strict) return undefined;
        throw error;
      }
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
