import type { AttributeValue } from '@aws-sdk/client-dynamodb-streams';
import { unmarshall } from '@aws-sdk/util-dynamodb';
import { recoverKeyAttributes } from '@bm8/aws-dynamodb/next';
import type { DynamoDBRecord, EntityMap, RecordMeta } from './types';

export type MissingImage = 'NewImage' | 'OldImage' | 'NewImage and OldImage';

export type ClassifiedRecord =
  | {
      kind: 'insert';
      entityName: string;
      entity: Record<string, unknown>;
      meta: RecordMeta;
    }
  | {
      kind: 'modify';
      entityName: string;
      oldEntity: Record<string, unknown>;
      newEntity: Record<string, unknown>;
      meta: RecordMeta;
    }
  | {
      kind: 'remove';
      entityName: string;
      entity: Record<string, unknown>;
      meta: RecordMeta;
    }
  | { kind: 'skip' }
  | { kind: 'unknown-type'; type: string; meta: RecordMeta }
  | {
      kind: 'missing-image';
      event: 'INSERT' | 'MODIFY' | 'REMOVE';
      missing: MissingImage;
      meta: RecordMeta;
    };

type UnmarshallInput = Parameters<typeof unmarshall>[0];

const unmarshallImage = (
  image: Record<string, AttributeValue>,
): Record<string, unknown> => unmarshall(image as unknown as UnmarshallInput);

const findEntity = (entities: EntityMap, type: string) =>
  Object.entries(entities).find(([, definition]) => definition.type === type);

const extractMeta = (record: DynamoDBRecord): RecordMeta => {
  const keys = record.dynamodb?.Keys;
  return {
    key: keys ? (unmarshallImage(keys) as RecordMeta['key']) : { PK: '', SK: '' },
    eventID: record.eventID ?? '',
    sequenceNumber: record.dynamodb?.SequenceNumber ?? '',
    approximateCreationDateTime: record.dynamodb?.ApproximateCreationDateTime,
  };
};

export const classifyRecord = (
  record: DynamoDBRecord,
  entities: EntityMap,
): ClassifiedRecord => {
  if (record.eventName === 'INSERT') {
    const newImage = record.dynamodb?.NewImage;
    if (!newImage) {
      return {
        kind: 'missing-image',
        event: 'INSERT',
        missing: 'NewImage',
        meta: extractMeta(record),
      };
    }
    const entity = unmarshallImage(newImage);
    const type = entity.type;
    if (typeof type !== 'string') return { kind: 'skip' };
    const found = findEntity(entities, type);
    if (!found) {
      return { kind: 'unknown-type', type, meta: extractMeta(record) };
    }
    const [entityName, definition] = found;
    return {
      kind: 'insert',
      entityName,
      entity: recoverKeyAttributes(definition, entity),
      meta: extractMeta(record),
    };
  }
  if (record.eventName === 'MODIFY') {
    const newImage = record.dynamodb?.NewImage;
    const oldImage = record.dynamodb?.OldImage;
    if (!newImage || !oldImage) {
      const missing: MissingImage =
        !newImage && !oldImage
          ? 'NewImage and OldImage'
          : !newImage
            ? 'NewImage'
            : 'OldImage';
      return {
        kind: 'missing-image',
        event: 'MODIFY',
        missing,
        meta: extractMeta(record),
      };
    }
    const newEntity = unmarshallImage(newImage);
    const oldEntity = unmarshallImage(oldImage);
    const type = newEntity.type;
    if (typeof type !== 'string') return { kind: 'skip' };
    const found = findEntity(entities, type);
    if (!found) {
      return { kind: 'unknown-type', type, meta: extractMeta(record) };
    }
    const [entityName, definition] = found;
    return {
      kind: 'modify',
      entityName,
      oldEntity: recoverKeyAttributes(definition, oldEntity),
      newEntity: recoverKeyAttributes(definition, newEntity),
      meta: extractMeta(record),
    };
  }
  if (record.eventName === 'REMOVE') {
    const oldImage = record.dynamodb?.OldImage;
    if (!oldImage) {
      return {
        kind: 'missing-image',
        event: 'REMOVE',
        missing: 'OldImage',
        meta: extractMeta(record),
      };
    }
    const entity = unmarshallImage(oldImage);
    const type = entity.type;
    if (typeof type !== 'string') return { kind: 'skip' };
    const found = findEntity(entities, type);
    if (!found) {
      return { kind: 'unknown-type', type, meta: extractMeta(record) };
    }
    const [entityName, definition] = found;
    return {
      kind: 'remove',
      entityName,
      entity: recoverKeyAttributes(definition, entity),
      meta: extractMeta(record),
    };
  }
  return { kind: 'skip' };
};
