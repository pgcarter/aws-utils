export {
  createDynamoClient,
  type CreateDynamoClientOptions,
  type DynamoClient,
  type Entities,
  type EntityOperations,
  type StoredRow,
} from './client.js';
export { isConditionFailure, type Where } from './condition.js';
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
