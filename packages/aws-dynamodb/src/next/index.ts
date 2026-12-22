export {
  createDynamoClient,
  type CreateDynamoClientOptions,
  type DynamoClient,
  type Entities,
  type EntityOperations,
} from './client.js';
export type { Where } from './condition.js';
export {
  type AttributeDefinition,
  type Attributes,
  type AttributeType,
  type AuditFields,
  defineEntity,
  type EntityConfig,
  type EntityDefinition,
  type IndexName,
  type IndexTemplates,
  type KeyTemplates,
  opaque,
  type Opaque,
  type RowOf,
} from './definition.js';
export { conditionFailureIndexes, isConditionFailure } from './failures.js';
export type { StoredRow } from './rows.js';
export type { TransactClient, TransactOperation, TransactOperations } from './transact.js';
