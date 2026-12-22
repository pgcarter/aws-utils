import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { Entities, EntityDefinition, OperationName } from './definition.js';
import { isWriteConditionFailure, retryConflicts } from './failures.js';
import { createQueries, type EntityQueries } from './queries.js';
import { recoverKeyAttributes } from './recover.js';
import {
  type ConditionOptions,
  createWrite,
  deleteParams,
  fillKey,
  type ItemWrite,
  updateParams,
  updateWrite,
  upsertWrite,
  type Values,
  type WriteOptions,
} from './requests.js';
import type { Changes, Conditional, Key, Patch, Row, StoredRow, Unconditional } from './rows.js';
import { createTransact, type TransactClient, type TransactOperation } from './transact.js';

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
  /** Deletes an item and returns it, or resolves to `undefined` if there wasn't one. */
  delete: (
    key: Key<D>,
    options?: Conditional<D, Actor>,
  ) => Promise<StoredRow<D, Actor> | undefined>;
  get: (
    key: Key<D>,
    options?: { consistent?: boolean },
  ) => Promise<StoredRow<D, Actor> | undefined>;
}

export type DynamoClient<E extends Entities, Actor extends object> = {
  [K in keyof E]: EntityOperations<E[K], Actor> & EntityQueries<E[K], Actor>;
} & {
  /**
   * Applies every operation, or none of them. Rejects if any condition fails,
   * including a `where`; {@link conditionFailureIndexes} says which. With no
   * operations it does nothing.
   *
   * ```ts
   * await db.transact((tx) => [tx.Order.create(order), tx.Stock.update(key, {}, { add: { units: -1 } })]);
   * ```
   */
  transact: (
    operations: (tx: TransactClient<E, Actor>) => readonly TransactOperation[],
  ) => Promise<void>;
};

export interface CreateDynamoClientOptions<E extends Entities, Actor extends object> {
  tableName: string;
  /** Names become the client's properties. `transact` is reserved. */
  entities: E & { transact?: never };
  getActor: () => Actor | Promise<Actor>;
  client?: DynamoDBClient;
}

/**
 * Resolves to `undefined` if the write's `where` fails, or if the item is
 * missing and that's expected. An item of another entity type still rejects.
 */
const unlessExpectedFailure = async <T>(
  entity: EntityDefinition,
  { where, canBeMissing }: ConditionOptions & { canBeMissing: boolean },
  write: () => Promise<T>,
): Promise<T | undefined> => {
  try {
    return await write();
  } catch (error) {
    if (!isWriteConditionFailure(error)) throw error;
    // The failed condition returns the stored item, if there is one, in DynamoDB's own format.
    const isExpected = error.Item
      ? where !== undefined && error.Item.type?.S === entity.type
      : canBeMissing;
    if (isExpected) return undefined;
    throw error;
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
  const getAudit = async () => ({ actor: await getActor(), now: new Date().toISOString() });

  /** Sends one item's write, stamping any audit fields. */
  const send = async (entity: EntityDefinition, write: ItemWrite) => {
    const command = new UpdateCommand({
      TableName: tableName,
      ...updateParams(write, entity.audit ? await getAudit() : undefined),
      ReturnValues: 'ALL_NEW',
      ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
    });
    const { Attributes } = await retryConflicts(() => doc.send(command));
    return Attributes && recoverKeyAttributes(entity, Attributes);
  };

  /** Sends a write that may have a `where`, with which a missing item is expected too. */
  const sendMerge = (entity: EntityDefinition, write: ItemWrite, { where }: WriteOptions = {}) =>
    unlessExpectedFailure(entity, { where, canBeMissing: where !== undefined }, () =>
      send(entity, write),
    );

  const operationsFor = (entity: EntityDefinition) => ({
    create: async (row: Values) => send(entity, createWrite(entity, row)),
    upsert: async (row: Values, options?: WriteOptions) =>
      sendMerge(entity, upsertWrite(entity, row, options), options),
    update: async (key: Values, patch: Values, options?: WriteOptions) =>
      sendMerge(entity, updateWrite(entity, key, patch, options), options),
    delete: async (key: Values, options: ConditionOptions = {}) => {
      const command = new DeleteCommand({
        TableName: tableName,
        ...deleteParams(entity, key, options),
        ReturnValues: 'ALL_OLD',
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      });
      return unlessExpectedFailure(entity, { ...options, canBeMissing: true }, async () => {
        const { Attributes } = await retryConflicts(() => doc.send(command));
        return Attributes && recoverKeyAttributes(entity, Attributes);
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
      return Item && recoverKeyAttributes(entity, Item);
    },
  }) satisfies Record<OperationName, unknown>;

  return {
    ...Object.fromEntries(
      Object.entries(entities).map(([name, entity]) => [
        name,
        { ...createQueries({ doc, tableName }, entity), ...operationsFor(entity) },
      ]),
    ),
    transact: createTransact({ doc, tableName, entities, getAudit }),
  } as unknown as DynamoClient<E, Actor>;
};
