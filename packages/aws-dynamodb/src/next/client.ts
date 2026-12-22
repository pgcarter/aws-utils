import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { buildUpdateExpression } from '../updateExpression.js';
import { type AnyWhere, buildCondition, isConditionFailure, type Where } from './condition.js';
import { retryConflicts } from './conflicts.js';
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

/** Attributes to delete from an item, even if the write also sets them. Only optional ones can be. */
type Remove<D> = readonly OptionalKeys<Row<D>>[];

/**
 * Amounts to add to numeric attributes, atomically. An absent one counts from
 * zero. In an `upsert` the row's own value for the attribute is ignored, even if
 * that creates the item; an `update` can't both add to and set one.
 */
type Add<D> =
  D extends EntityDefinition<string, infer R, string, boolean, infer Counter>
    ? { [Name in Counter]?: number } & { [Name in Exclude<keyof R, Counter>]?: never }
    : never;

/** What a write can do besides setting attributes. */
interface Changes<D> {
  add?: Add<D>;
  remove?: Remove<D>;
}

/** A condition on the stored item. If it fails, the write changes nothing and resolves to `undefined`. */
interface Conditional<D, Actor extends object> {
  where?: Where<StoredRow<D, Actor>>;
}

interface Unconditional {
  where?: undefined;
}

/** Every write rejects if the stored item is of another entity type, even with `where`. */
export interface EntityOperations<D extends EntityDefinition, Actor extends object> {
  /** Writes a new item. Fails if one already exists at the same key. */
  create: (row: Row<D>) => Promise<StoredRow<D, Actor>>;
  /** Creates the item, or merges into the one there: omitted attributes are left alone. */
  upsert: {
    (row: Row<D>, options?: Changes<D> & Unconditional): Promise<StoredRow<D, Actor>>;
    (
      row: Row<D>,
      options: Changes<D> & Conditional<D, Actor>,
    ): Promise<StoredRow<D, Actor> | undefined>;
  };
  /** Changes an existing item. If there isn't one, fails, or with `where` resolves to `undefined`. */
  update: {
    (
      key: Key<D>,
      patch: Patch<D>,
      options?: Changes<D> & Unconditional,
    ): Promise<StoredRow<D, Actor>>;
    (
      key: Key<D>,
      patch: Patch<D>,
      options: Changes<D> & Conditional<D, Actor>,
    ): Promise<StoredRow<D, Actor> | undefined>;
  };
  /**
   * Deletes an item and returns it, or `undefined` if there wasn't one. With
   * `strict` a missing item is an error, even with `where`.
   */
  delete: {
    (key: Key<D>, options: { strict: true } & Unconditional): Promise<StoredRow<D, Actor>>;
    (
      key: Key<D>,
      options?: { strict?: boolean } & Conditional<D, Actor>,
    ): Promise<StoredRow<D, Actor> | undefined>;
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

/** What callers can ask of a write besides the attributes to set. */
interface WriteOptions {
  add?: Values;
  remove?: readonly string[];
  where?: AnyWhere;
}

/** One item's write, with every stored attribute worked out. */
interface ItemWrite {
  Key: { PK: string; SK: string };
  set: Values;
  add?: Values;
  remove?: readonly string[];
  condition: ExpressionParts & { ConditionExpression: string };
}

interface ExpressionParts {
  ExpressionAttributeNames?: Record<string, string>;
  ExpressionAttributeValues?: Values;
}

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

/** An index's keys, under the attribute names they're stored as. */
const storedIndexKeys = (index: string, { PK, SK }: { PK: string; SK: string }) => ({
  [`${index}PK`]: PK,
  [`${index}SK`]: SK,
});

/** Every index's keys, leaving out a sparse index the item has too few attributes for. */
const indexKeys = (entity: EntityDefinition, row: Values): Values => {
  const keys: Values = {};
  for (const [index, templates] of Object.entries(entity.indexes)) {
    if (templates.sparse && placeholders(templates).some((name) => isAbsent(row[name]))) continue;
    Object.assign(keys, storedIndexKeys(index, fillKey(entity, templates, row)));
  }
  return keys;
};

/**
 * What a write to an item that may already exist does to its index keys.
 *
 * The stored item isn't read, so an index's keys can only be rebuilt from the
 * write itself. A write that changes some of the attributes they're built from
 * but not all is refused, because the keys would no longer match the item.
 */
const indexChanges = (
  entity: EntityDefinition,
  { key, written, removed }: { key: Values; written: Values; removed: ReadonlySet<string> },
) => {
  const keyNames = placeholders(entity.key);
  // Only the key itself can be trusted: `key` may be a stored row that is out of date.
  const known = { ...written, ...Object.fromEntries(keyNames.map((name) => [name, key[name]])) };
  const set: Values = {};
  const remove: string[] = [];
  for (const [index, templates] of Object.entries(entity.indexes)) {
    const needed = placeholders(templates);
    const missing = needed.find((name) => known[name] === undefined);
    if (needed.some((name) => removed.has(name))) {
      remove.push(...Object.keys(storedIndexKeys(index, templates)));
    } else if (missing === undefined) {
      Object.assign(set, storedIndexKeys(index, fillKey(entity, templates, known)));
    } else {
      const changed = needed.find((name) => !keyNames.includes(name) && written[name] !== undefined);
      if (changed) {
        const hint = entity.attributes[missing]?.optional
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

/**
 * An update and its condition. DynamoDB rejects empty expressions, so with
 * nothing to change only the condition is sent.
 */
const withCondition = (
  { UpdateExpression, ...update }: ExpressionParts & { UpdateExpression: string },
  condition: ItemWrite['condition'],
) => ({
  ...(UpdateExpression === '' ? {} : { UpdateExpression }),
  ConditionExpression: condition.ConditionExpression,
  ExpressionAttributeNames: {
    ...update.ExpressionAttributeNames,
    ...condition.ExpressionAttributeNames,
  },
  ExpressionAttributeValues: {
    ...update.ExpressionAttributeValues,
    ...condition.ExpressionAttributeValues,
  },
});

/**
 * Resolves to `undefined` if the write's `where` fails, or if the item is
 * missing and that's expected. An item of another entity type still rejects.
 */
const unlessExpectedFailure = async <T>(
  entity: EntityDefinition,
  { where, canBeMissing }: { where?: AnyWhere; canBeMissing: boolean },
  write: () => Promise<T>,
): Promise<T | undefined> => {
  try {
    return await write();
  } catch (error) {
    if (!isConditionFailure(error)) throw error;
    // The failed condition returns the stored item, if there is one, in DynamoDB's own format.
    const isExpected = error.Item
      ? where !== undefined && error.Item.type?.S === entity.type
      : canBeMissing;
    if (isExpected) return undefined;
    throw error;
  }
};

/** The amounts to add, refusing any that can't be added to. */
const additions = (entity: EntityDefinition, add: Values, removed: ReadonlySet<string>): Values => {
  const keyNames = [entity.key, ...Object.values(entity.indexes)].flatMap(placeholders);
  const amounts = Object.entries(add).filter(([, amount]) => amount !== undefined);
  for (const [name] of amounts) {
    if (!Object.hasOwn(entity.attributes, name) || entity.attributes[name]!.type !== 'number') {
      throw new Error(`${entity.type}: can't add to "${name}", which is not a number`);
    }
    if (keyNames.includes(name)) {
      throw new Error(`${entity.type}: can't add to "${name}", which is part of a key`);
    }
    if (removed.has(name)) {
      throw new Error(`${entity.type}: can't both add to and remove "${name}"`);
    }
  }
  return Object.fromEntries(amounts);
};

const assertKeyUnchanged = (entity: EntityDefinition, key: Values, patch: Values) => {
  const changed = placeholders(entity.key).find(
    (name) => patch[name] !== undefined && patch[name] !== key[name],
  );
  if (changed) {
    throw new Error(`${entity.type}: key attribute "${changed}" can't be changed`);
  }
};

const assertNotSetAndAdded = (entity: EntityDefinition, patch: Values, add: Values = {}) => {
  const both = Object.keys(add).find((name) => add[name] !== undefined && patch[name] !== undefined);
  if (both) {
    throw new Error(`${entity.type}: can't both add to and set "${both}"`);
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

  /** Sends one item's write, stamping any audit fields. */
  const write = async (entity: EntityDefinition, { Key, set, add, remove, condition }: ItemWrite) => {
    const audit = entity.audit
      ? { actor: await getActor(), now: new Date().toISOString() }
      : undefined;
    const command = new UpdateCommand({
      TableName: tableName,
      Key,
      ...withCondition(buildUpdateExpression(set, remove, audit, add), condition),
      ReturnValues: 'ALL_NEW',
      ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
    });
    const { Attributes } = await retryConflicts(() => doc.send(command));
    return Attributes;
  };

  /** A write to an item that may already exist, keeping its index keys in step. */
  const merge = async (
    entity: EntityDefinition,
    { key, attributes, canCreate }: { key: Values; attributes: Values; canCreate: boolean },
    { add = {}, remove = [], where }: WriteOptions,
  ) => {
    const Key = fillKey(entity, entity.key, key);
    const removed = new Set(remove);
    const added = additions(entity, add, removed);
    // DynamoDB allows only one change per attribute: adding or removing wins over writing.
    const written = Object.fromEntries(
      Object.entries(declaredAttributes(entity, attributes)).filter(
        ([name]) => !removed.has(name) && !Object.hasOwn(added, name),
      ),
    );
    const indexes = indexChanges(entity, { key, written, removed });
    const item: ItemWrite = {
      Key,
      set: { ...written, ...indexes.set, ...(canCreate ? { type: entity.type } : {}) },
      add: added,
      remove: [...removed, ...indexes.remove],
      condition: buildCondition(entity.type, { where, canCreate }),
    };
    return unlessExpectedFailure(entity, { where, canBeMissing: where !== undefined }, () =>
      write(entity, item),
    );
  };

  const operationsFor = (entity: EntityDefinition) => ({
    create: async (row: Values) =>
      write(entity, {
        Key: fillKey(entity, entity.key, row),
        set: { ...declaredAttributes(entity, row), ...indexKeys(entity, row), type: entity.type },
        condition: { ConditionExpression: 'attribute_not_exists(PK)' },
      }),
    upsert: async (row: Values, options: WriteOptions = {}) =>
      merge(entity, { key: row, attributes: row, canCreate: true }, options),
    update: async (key: Values, patch: Values, options: WriteOptions = {}) => {
      assertKeyUnchanged(entity, key, patch);
      assertNotSetAndAdded(entity, patch, options.add);
      return merge(entity, { key, attributes: patch, canCreate: false }, options);
    },
    delete: async (
      key: Values,
      { strict = false, where }: { strict?: boolean; where?: AnyWhere } = {},
    ) => {
      const command = new DeleteCommand({
        TableName: tableName,
        Key: fillKey(entity, entity.key, key),
        ...buildCondition(entity.type, { where }),
        ReturnValues: 'ALL_OLD',
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      });
      return unlessExpectedFailure(entity, { where, canBeMissing: !strict }, async () => {
        const { Attributes } = await retryConflicts(() => doc.send(command));
        return Attributes;
      });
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
