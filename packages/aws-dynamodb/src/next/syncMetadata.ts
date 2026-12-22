import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  paginateQuery,
  PutCommand,
} from '@aws-sdk/lib-dynamodb';
import { DB_METADATA } from '../syncMetadata.js';
import { LIBRARY_VERSION } from '../version.js';
import type { Entities, EntityDefinition, IndexName } from './definition.js';
import { keyNames, type Values } from './requests.js';

/** Where `@bm8/aws-dynamodb-migrate` keeps its ledger and lock. */
const DB_MIGRATE = 'DB_MIGRATE';

/** Sort keys of the items in the `DB_METADATA` partition. */
const metadataSk = {
  table: 'TABLE',
  entity: (type: string) => `ENTITY#${type}`,
  index: (name: IndexName) => `INDEX#${name}`,
} as const;

type MetadataItem = Values & { SK: string };

export interface SyncMetadataOptions<Actor extends object> {
  tableName: string;
  /** The same entities given to `createDynamoClient`. */
  entities: Entities;
  /** Recorded as `syncedBy` on the `TABLE` item. */
  getActor: () => Actor | Promise<Actor>;
  client?: DynamoDBClient;
  /**
   * With `false`, metadata for an entity that isn't in `entities` is an error,
   * thrown before anything is written, instead of being removed. Use it if
   * several apps describe parts of one table. Defaults to `true`.
   */
  prune?: boolean;
}

/** Sort keys of the `DB_METADATA` items a sync wrote and removed. */
export interface SyncMetadataResult {
  written: string[];
  removed: string[];
}

/** Checked here as well as by `defineEntity`, as a definition can be written by hand. */
const assertCanSync = (definitions: readonly EntityDefinition[]) => {
  const seen = new Set<string>();
  for (const { type, key, indexes } of definitions) {
    if (type === DB_METADATA) {
      throw new Error(`syncMetadata: '${type}' is a reserved entity type`);
    }
    if (seen.has(type)) {
      throw new Error(`syncMetadata: entity type '${type}' appears more than once`);
    }
    seen.add(type);
    const reserved = [key, ...Object.values(indexes)].find(({ PK }) =>
      [DB_METADATA, DB_MIGRATE].includes(PK),
    );
    if (reserved) {
      throw new Error(`syncMetadata: '${reserved.PK}' is a reserved partition key (in ${type})`);
    }
  }
};

const describeEntity = (
  clientKey: string,
  { type, description, audit, attributes, key, indexes, queries }: EntityDefinition,
): MetadataItem => ({
  SK: metadataSk.entity(type),
  entityType: type,
  clientKey,
  description,
  audit,
  attributes,
  keys: { PK: key.PK, SK: key.SK },
  indexes,
  queries,
});

const describeIndex = (index: IndexName, definitions: readonly EntityDefinition[]): MetadataItem => ({
  SK: metadataSk.index(index),
  keySchema: [
    { AttributeName: keyNames(index).PK, KeyType: 'HASH' },
    { AttributeName: keyNames(index).SK, KeyType: 'RANGE' },
  ],
  usedBy: definitions.flatMap(({ type, indexes }) => {
    const templates = indexes[index];
    return templates ? [{ entityType: type, ...templates }] : [];
  }),
});

/**
 * Describes the table in its own `DB_METADATA` partition: a `TABLE` item, an
 * `ENTITY#<TYPE>` item for each entity and an `INDEX#<name>` item for each index
 * in use. Any other item there is removed. Idempotent; needs Query, PutItem and
 * DeleteItem. Call it yourself, such as from a deploy script: the client never does.
 */
export const syncMetadata = async <Actor extends object>({
  tableName,
  entities,
  getActor,
  client,
  prune = true,
}: SyncMetadataOptions<Actor>): Promise<SyncMetadataResult> => {
  const definitions = Object.values(entities);
  assertCanSync(definitions);

  const doc = DynamoDBDocumentClient.from(client ?? new DynamoDBClient({}), {
    marshallOptions: { removeUndefinedValues: true },
  });
  const indexes = [
    ...new Set(definitions.flatMap((definition) => Object.keys(definition.indexes) as IndexName[])),
  ].toSorted();
  const items: MetadataItem[] = [
    {
      SK: metadataSk.table,
      tableName,
      indexes,
      entityTypes: definitions.map(({ type }) => type),
      libraryVersion: LIBRARY_VERSION,
      syncedAt: new Date().toISOString(),
      syncedBy: await getActor(),
    },
    ...Object.entries(entities).map(([clientKey, entity]) => describeEntity(clientKey, entity)),
    ...indexes.map((index) => describeIndex(index, definitions)),
  ];
  const written = items.map(({ SK }) => SK);

  const removed: string[] = [];
  const pages = paginateQuery(
    { client: doc },
    {
      TableName: tableName,
      KeyConditionExpression: 'PK = :pk',
      ProjectionExpression: 'SK',
      ExpressionAttributeValues: { ':pk': DB_METADATA },
      ConsistentRead: true,
    },
  );
  for await (const { Items = [] } of pages) {
    removed.push(...Items.map(({ SK }) => SK as string).filter((SK) => !written.includes(SK)));
  }
  const unknown = removed.filter((SK) => SK.startsWith(metadataSk.entity('')));
  if (!prune && unknown.length > 0) {
    throw new Error(
      `syncMetadata: ${tableName} describes entities that weren't given: ${unknown.join(', ')}. ` +
        'Nothing was written. Add them to entities, or allow prune to remove them',
    );
  }

  for (const item of items) {
    const Item = { PK: DB_METADATA, type: DB_METADATA, ...item };
    await doc.send(new PutCommand({ TableName: tableName, Item }));
  }
  for (const SK of removed) {
    await doc.send(new DeleteCommand({ TableName: tableName, Key: { PK: DB_METADATA, SK } }));
  }
  return { written, removed };
};
