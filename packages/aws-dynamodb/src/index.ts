export { InvalidAfterError } from './after.js';
export {
  createDynamoClient,
  type CreateDynamoClientOptions,
  type DynamoClient,
  type EntityOperations,
} from './client.js';
export type { Where } from './condition.js';
export {
  type AttributeDefinition,
  type Attributes,
  type AttributeType,
  type AuditFields,
  DB_METADATA,
  defineEntity,
  type Entities,
  type EntityConfig,
  type EntityDefinition,
  type IndexName,
  type IndexTemplates,
  type KeyTemplates,
  type NamedQuery,
  OPERATION_NAMES,
  opaque,
  type Opaque,
  type QueryConfig,
  type RowOf,
} from './definition.js';
export { conditionFailureIndexes, isConditionFailure } from './failures.js';
export type { EntityQueries, Page, PageOptions, QueryOptions } from './queries.js';
export { recoverKeyAttributes } from './recover.js';
export type { StoredRow } from './rows.js';
export { canMatchSortKey } from './sortKeyMatch.js';
export { syncMetadata, type SyncMetadataOptions, type SyncMetadataResult } from './syncMetadata.js';
export type { TransactClient, TransactOperation, TransactOperations } from './transact.js';
