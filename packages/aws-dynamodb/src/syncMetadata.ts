import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  PutCommand,
  QueryCommand,
} from '@aws-sdk/lib-dynamodb';
import type { AnyEntityDefinition, IndexName } from './index.js';
import { LIBRARY_VERSION } from './version.js';

/** Reserved PK value and entity type for the table's metadata registry. */
export const DB_METADATA = 'DB_METADATA';

/** Sort keys of the items in the `DB_METADATA` partition. */
const metadataSk = {
  table: 'TABLE',
  entity: (type: string) => `ENTITY#${type}`,
  index: (name: IndexName) => `INDEX#${name}`,
} as const;

export interface SyncMetadataOptions<Actor extends object> {
  tableName: string;
  /** The same entities map given to `createDynamoClient`. */
  entities: Record<string, AnyEntityDefinition>;
  /** Recorded as `syncedBy` on the TABLE item. */
  getActor: () => Actor | Promise<Actor>;
  client?: DynamoDBClient;
}

/**
 * Writes the table's `DB_METADATA` partition from code: one `TABLE` item, one
 * `ENTITY#<TYPE>` item per entity and one `INDEX#<name>` item per GSI in use,
 * then deletes any other `DB_METADATA` item. Idempotent; needs Query, PutItem
 * and DeleteItem on the table. Call it explicitly, e.g. from a deploy script.
 */
export const syncMetadata = async <Actor extends object>({
  tableName,
  entities,
  getActor,
  client,
}: SyncMetadataOptions<Actor>): Promise<void> => {
  const defs = Object.values(entities);
  const seen = new Set<string>();
  for (const def of defs) {
    if (seen.has(def.type)) {
      throw new Error(`syncMetadata: entity type '${def.type}' appears more than once`);
    }
    seen.add(def.type);
  }

  const doc = DynamoDBDocumentClient.from(client ?? new DynamoDBClient({}));
  const indexNames = [
    ...new Set(defs.flatMap((def) => Object.keys(def.indexes) as IndexName[])),
  ].sort();

  const items: Record<string, unknown>[] = [
    {
      SK: metadataSk.table,
      tableName,
      indexes: indexNames,
      entityTypes: defs.map((def) => def.type),
      libraryVersion: LIBRARY_VERSION,
      syncedAt: new Date().toISOString(),
      syncedBy: await getActor(),
    },
  ];

  for (const [clientKey, def] of Object.entries(entities)) {
    items.push({
      SK: metadataSk.entity(def.type),
      entityType: def.type,
      clientKey,
      keys: { PK: def.keys.PK, SK: def.keys.SK },
      indexes: def.indexes,
      audit: def.audit,
      ...(def.description === undefined ? {} : { description: def.description }),
    });
  }

  for (const index of indexNames) {
    items.push({
      SK: metadataSk.index(index),
      keySchema: [
        { AttributeName: `${index}PK`, KeyType: 'HASH' },
        { AttributeName: `${index}SK`, KeyType: 'RANGE' },
      ],
      usedBy: defs.flatMap((def) => {
        const t = def.indexes[index];
        return t ? [{ entityType: def.type, PK: t.PK, SK: t.SK, sparse: t.sparse }] : [];
      }),
    });
  }

  for (const item of items) {
    await doc.send(
      new PutCommand({
        TableName: tableName,
        Item: { PK: DB_METADATA, type: DB_METADATA, ...item },
      }),
    );
  }

  const keep = new Set(items.map((item) => item.SK));
  let exclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const { Items, LastEvaluatedKey } = await doc.send(
      new QueryCommand({
        TableName: tableName,
        KeyConditionExpression: '#pk = :pk',
        ProjectionExpression: '#sk',
        ExpressionAttributeNames: { '#pk': 'PK', '#sk': 'SK' },
        ExpressionAttributeValues: { ':pk': DB_METADATA },
        ExclusiveStartKey: exclusiveStartKey,
      }),
    );
    for (const { SK } of Items ?? []) {
      if (keep.has(SK)) continue;
      await doc.send(new DeleteCommand({ TableName: tableName, Key: { PK: DB_METADATA, SK } }));
    }
    exclusiveStartKey = LastEvaluatedKey;
  } while (exclusiveStartKey);
};
