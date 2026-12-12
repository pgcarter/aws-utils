import { randomUUID } from 'node:crypto';
import { DeleteItemCommand, type DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  createDynamoClient,
  defineEntity,
  type DynamoClient,
  type EntityAttrs,
} from '@bm8/aws-dynamodb';
import { MigrationLockedError } from './errors.js';
import { DEFAULT_ACTOR, LEDGER_PK, type LedgerActor } from './ledger.js';
import type { MigrationLogger } from './logger.js';

/** The single sort key the lock row occupies within the `DB_MIGRATE` partition. */
export const LOCK_SK = 'LOCK' as const;

const lockEntity = defineEntity<{
  actor: string; // the actor id that holds the lock
  acquiredAt: string; // ISO timestamp the lock was taken
  runId: string; // unique per run; release is conditional on it still matching
}>()('DB_MIGRATE_LOCK', {
  keys: { PK: LEDGER_PK, SK: LOCK_SK },
  audit: false,
  description: 'The migration lock, present while a run is in progress',
});

/**
 * The lock row: a single item whose mere presence in the `DB_MIGRATE` partition
 * means a run is in progress. Carries who took it and when, so a stale lock left
 * by a crashed run can be attributed before it is force-cleared, plus a `runId`
 * unique to the run that took it, so a run only ever releases its own lock. Its own `type`
 * discriminator (`DB_MIGRATE_LOCK`) lets `readLedger` tell it apart from ledger rows.
 */
export type LockAttrs = EntityAttrs<typeof lockEntity>;

const lockEntities = { lock: lockEntity };

export type LockClient = DynamoClient<typeof lockEntities, LedgerActor>;

/**
 * Stand up the core's internal client for the lock row, against the same table
 * the ledger and migrations target. Mirrors {@link createLedgerClient}.
 */
export const createLockClient = (
  tableName: string,
  dynamoClient: DynamoDBClient | undefined,
  actor: LedgerActor,
): LockClient =>
  createDynamoClient({
    tableName,
    entities: lockEntities,
    client: dynamoClient,
    getActor: () => actor,
  });

/**
 * Take the lock with a conditional create (`attribute_not_exists`). If another
 * run already holds it the conditional write fails, and this rejects with
 * {@link MigrationLockedError} reporting the current holder — never overwriting
 * the standing lock.
 *
 * Resolves to the `runId` stamped on the lock row — the token this run must
 * present to {@link releaseLock}.
 */
export const acquireLock = async (
  client: LockClient,
  actorId: string,
  acquiredAt: string,
): Promise<string> => {
  const runId = randomUUID();
  try {
    await client.lock.put({ PK: LEDGER_PK, SK: LOCK_SK, actor: actorId, acquiredAt, runId });
    return runId;
  } catch (error) {
    if (error instanceof Error && error.name === 'ConditionalCheckFailedException') {
      // Best-effort read of who holds it, to make the error actionable.
      const held = await client.lock.get({ PK: LEDGER_PK, SK: LOCK_SK });
      throw new MigrationLockedError(held?.actor, held?.acquiredAt);
    }
    throw error;
  }
};

/**
 * Release this run's lock. The delete is conditional on the row's `runId` still
 * matching the one {@link acquireLock} returned, so a run whose lock was
 * force-cleared — and possibly re-taken by another run — never deletes a lock it
 * does not own. In that case it leaves the row alone and warns through the
 * logger rather than throwing: this run's work is done, and the standing lock
 * (if any) belongs to someone else.
 *
 * Any other failure (throttling, network) propagates to the caller.
 */
export const releaseLock = async (
  dynamoClient: DynamoDBClient,
  tableName: string,
  runId: string,
  logger: MigrationLogger,
): Promise<void> => {
  try {
    await dynamoClient.send(
      new DeleteItemCommand({
        TableName: tableName,
        Key: { PK: { S: LEDGER_PK }, SK: { S: LOCK_SK } },
        ConditionExpression: 'runId = :runId',
        ExpressionAttributeValues: { ':runId': { S: runId } },
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      }),
    );
  } catch (error) {
    if (error instanceof Error && error.name === 'ConditionalCheckFailedException') {
      const current = (error as { Item?: Record<string, { S?: string }> }).Item;
      logger.warn(
        current
          ? `Migration lock is now held by another run (${current.actor?.S ?? 'unknown'}` +
              `${current.acquiredAt?.S ? ` since ${current.acquiredAt.S}` : ''}); ` +
              `it was force-unlocked during this run. Leaving it in place.`
          : `Migration lock was already cleared (force-unlocked during this run); nothing to release.`,
      );
      return;
    }
    throw error;
  }
};

export interface ForceUnlockOptions {
  /** The table the lock lives in. */
  tableName: string;
  /** Raw client carrying region/creds/endpoint, used to build the internal lock client. */
  dynamoClient?: DynamoDBClient;
  /** Actor recorded in ledger audit fields. Defaults to the tool's own identity. */
  actor?: LedgerActor;
}

/**
 * Human-initiated clearing of a stale lock left by a crashed run. Deletes the
 * lock row unconditionally and reports whether one was actually present, so a
 * caller (e.g. `unlock --force`) can distinguish "cleared a held lock" from
 * "nothing was locked".
 */
export const forceUnlock = async (options: ForceUnlockOptions): Promise<boolean> => {
  const { tableName, dynamoClient, actor = DEFAULT_ACTOR } = options;
  const client = createLockClient(tableName, dynamoClient, actor);
  const removed = await client.lock.delete({ PK: LEDGER_PK, SK: LOCK_SK });
  return removed !== undefined;
};
