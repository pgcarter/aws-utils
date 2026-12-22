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
   * thrown before anything is written, instead of being removed. It guards a
   * shared table against an app that knows only some of its entities. Items for
   * unused indexes are still removed. Defaults to `true`.
   */
  prune?: boolean;
}

/** Sort keys of the `DB_METADATA` items a sync wrote and removed. */
export interface SyncMetadataResult {
  written: string[];
  removed: string[];
}

/** Covers what `defineEntity` can't see, and definitions written by hand, which it never saw. */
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

/**
 * Definitions are plain data, so this only drops options left `undefined`. The
 * marshaller's `removeUndefinedValues` would too, but the SDK keeps that on the
 * caller's client, where it would change their other writes.
 */
const withoutUndefined = (entities: Entities) => JSON.parse(JSON.stringify(entities)) as Entities;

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
 * in use. Any other item there is removed (see `prune`). Idempotent; needs Query, PutItem and
 * DeleteItem. Call it yourself, such as from a deploy script: the client never does.
 */
export const syncMetadata = async <Actor extends object>({
  tableName,
  entities,
  getActor,
  client,
  prune = true,
}: SyncMetadataOptions<Actor>): Promise<SyncMetadataResult> => {
  const given = withoutUndefined(entities);
  const definitions = Object.values(given);
  assertCanSync(definitions);

  const doc = DynamoDBDocumentClient.from(client ?? new DynamoDBClient({}));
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
    ...Object.entries(given).map(([clientKey, entity]) => describeEntity(clientKey, entity)),
    ...indexes.map((index) => describeIndex(index, definitions)),
  ];
  const written = items.map(({ SK }) => SK);

  const stale: string[] = [];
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
    stale.push(...Items.map(({ SK }) => SK as string).filter((SK) => !written.includes(SK)));
  }
  const staleEntities = stale.filter((SK) => SK.startsWith(metadataSk.entity('')));
  if (!prune && staleEntities.length > 0) {
    throw new Error(
      `syncMetadata: ${tableName} describes entities that weren't given: ${staleEntities.join(', ')}. ` +
        'Nothing was written. Add them to entities, or allow prune to remove them',
    );
  }

  for (const item of items) {
    const Item = { PK: DB_METADATA, type: DB_METADATA, ...item };
    await doc.send(new PutCommand({ TableName: tableName, Item }));
  }
  for (const SK of stale) {
    await doc.send(new DeleteCommand({ TableName: tableName, Key: { PK: DB_METADATA, SK } }));
  }
  return { written, removed: stale };
};
