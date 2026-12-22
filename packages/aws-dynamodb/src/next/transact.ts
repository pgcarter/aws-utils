import {
  type DynamoDBDocumentClient,
  TransactWriteCommand,
  type TransactWriteCommandInput,
} from '@aws-sdk/lib-dynamodb';
import type { AuditPayload } from '../updateExpression.js';
import type { Entities, EntityDefinition } from './definition.js';
import { retryConflicts } from './failures.js';
import {
  checkParams,
  type ConditionOptions,
  createWrite,
  deleteParams,
  type ItemWrite,
  updateParams,
  updateWrite,
  upsertWrite,
  type Values,
  type WriteOptions,
} from './requests.js';
import type { Changes, Conditional, Key, Patch, Row } from './rows.js';

declare const operation: unique symbol;

/** One operation of a transaction. It does nothing until `transact` sends it. */
export interface TransactOperation {
  readonly [operation]: true;
}

/** An entity's writes, plus `check`, as parts of a transaction. A failed `where` rejects it. */
export interface TransactOperations<D extends EntityDefinition, Actor extends object> {
  /** Writes a new item. Fails if one already exists at the same key. */
  create: (row: Row<D>) => TransactOperation;
  /** Creates the item, or merges into the one there: omitted attributes are left alone. */
  upsert: (row: Row<D>, options?: Changes<D> & Conditional<D, Actor>) => TransactOperation;
  /** Changes an existing item. Fails if there isn't one at that key. */
  update: (
    key: Key<D>,
    patch: Patch<D>,
    options?: Changes<D> & Conditional<D, Actor>,
  ) => TransactOperation;
  /** Deletes an item. A missing one is fine, unless `where` needs it. */
  delete: (key: Key<D>, options?: Conditional<D, Actor>) => TransactOperation;
  /** Changes nothing, but fails if there's no item at that key or its `where` fails. */
  check: (key: Key<D>, options?: Conditional<D, Actor>) => TransactOperation;
}

export type TransactClient<E extends Entities, Actor extends object> = {
  [K in keyof E]: TransactOperations<E[K], Actor>;
};

type TransactItem = NonNullable<TransactWriteCommandInput['TransactItems']>[number];

/** What a {@link TransactOperation} really is. */
interface PendingOperation {
  isAudited: boolean;
  /** Takes the audit details only if `isAudited`. */
  toItem: (audit?: AuditPayload) => TransactItem;
}

export const createTransact = ({
  doc,
  tableName: TableName,
  entities,
  getAudit,
}: {
  doc: DynamoDBDocumentClient;
  tableName: string;
  entities: Entities;
  getAudit: () => Promise<AuditPayload>;
}) => {
  const pendingWrite = (entity: EntityDefinition, write: ItemWrite): PendingOperation => ({
    isAudited: entity.audit,
    toItem: (audit) => {
      const { UpdateExpression, ...params } = updateParams(write, audit);
      // Unlike a single write, an update in a transaction must change something.
      return UpdateExpression === undefined
        ? { ConditionCheck: { TableName, ...params } }
        : { Update: { TableName, UpdateExpression, ...params } };
    },
  });
  const pending = (item: TransactItem): PendingOperation => ({
    isAudited: false,
    toItem: () => item,
  });

  const operationsFor = (entity: EntityDefinition) => ({
    create: (row: Values) => pendingWrite(entity, createWrite(entity, row)),
    upsert: (row: Values, options?: WriteOptions) =>
      pendingWrite(entity, upsertWrite(entity, row, options)),
    update: (key: Values, patch: Values, options?: WriteOptions) =>
      pendingWrite(entity, updateWrite(entity, key, patch, options)),
    delete: (key: Values, options?: ConditionOptions) =>
      pending({ Delete: { TableName, ...deleteParams(entity, key, options) } }),
    check: (key: Values, options?: ConditionOptions) =>
      pending({ ConditionCheck: { TableName, ...checkParams(entity, key, options) } }),
  });
  const tx = Object.fromEntries(
    Object.entries(entities).map(([name, entity]) => [name, operationsFor(entity)]),
  );

  return async (build: (client: typeof tx) => readonly PendingOperation[]): Promise<void> => {
    const operations = build(tx);
    // DynamoDB rejects an empty transaction, but having nothing to write isn't a mistake.
    if (operations.length === 0) return;
    const audit = operations.some(({ isAudited }) => isAudited) ? await getAudit() : undefined;
    const command = new TransactWriteCommand({
      TransactItems: operations.map(({ isAudited, toItem }) => toItem(isAudited ? audit : undefined)),
    });
    await retryConflicts(() => doc.send(command));
  };
};
