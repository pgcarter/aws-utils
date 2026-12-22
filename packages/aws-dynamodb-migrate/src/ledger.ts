import type { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  createDynamoClient,
  defineEntity,
  type DynamoClient,
  type StoredRow,
} from '@bm8/aws-dynamodb/next';

/** The partition every ledger row (and the lock) lives in, within the user's table. */
export const LEDGER_PK = 'DB_MIGRATE' as const;

/** Actor recorded in the ledger's audit fields — who ran the migration. */
export type LedgerActor = { id: string };

/** Default actor when the caller does not supply one. */
export const DEFAULT_ACTOR: LedgerActor = { id: 'dynamodb-migrate' };

const ledgerEntity = defineEntity(LEDGER_PK, {
  description: 'A migration applied to this table',
  attributes: {
    /** The timestamp prefix. Rows written by 0.4.0 or earlier have it only in their key; reads fill it in. */
    migrationId: { type: 'string' },
    /** The human filename. */
    name: { type: 'string' },
    /** Hash of the migration's source bytes at apply time. */
    checksum: { type: 'string' },
    status: { type: { oneOf: ['applied', 'failed'] } },
    /** Failure message, recorded only on a `failed` row. */
    error: { type: 'string', optional: true },
  },
  key: { PK: LEDGER_PK, SK: '{migrationId}' },
  queries: { all: { index: 'key' } },
});

/**
 * A ledger row: the durable record that a migration ran against this table.
 * Lives in the target table's `DB_MIGRATE` partition, alongside the lock row;
 * read it with {@link readLedger}, which separates the two by `type`.
 */
export type LedgerAttrs = StoredRow<typeof ledgerEntity, LedgerActor>;

/** Status of a recorded migration. `failed` halts the line until repaired (retry/resolve). */
export type LedgerStatus = LedgerAttrs['status'];

const ledgerEntities = { ledger: ledgerEntity };

export type LedgerClient = DynamoClient<typeof ledgerEntities, LedgerActor>;

/**
 * Stand up the core's *own* internal client for persisting the ledger, against
 * the same table the user's migrations target. This is deliberately separate
 * from the user's forwarded `client`: it isolates "how the ledger is stored"
 * from "the client migrations use".
 */
export const createLedgerClient = (
  tableName: string,
  dynamoClient: DynamoDBClient | undefined,
  actor: LedgerActor,
): LedgerClient =>
  createDynamoClient({
    tableName,
    entities: ledgerEntities,
    client: dynamoClient,
    getActor: () => actor,
  });

/**
 * Every ledger row in the `DB_MIGRATE` partition, in id order. A query applies no
 * type filter, and the lock row shares this partition, so rows are kept by `type`.
 * There's no `max`: a run needs the whole history, however long.
 */
export const readLedger = async (ledger: LedgerClient): Promise<LedgerAttrs[]> =>
  (await ledger.ledger.all({}, { max: Number.MAX_SAFE_INTEGER })).filter((row) => row.type === LEDGER_PK);
