import { randomUUID } from 'node:crypto';
import type { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  createDynamoClient,
  defineEntity,
  type DynamoClient,
  isConditionFailure,
  type StoredRow,
} from '@bm8/aws-dynamodb/next';
import { MigrationLockedError } from './errors.js';
import { DEFAULT_ACTOR, LEDGER_PK, type LedgerActor } from './ledger.js';
import type { MigrationLogger } from './logger.js';

/** The single sort key the lock row occupies within the `DB_MIGRATE` partition. */
export const LOCK_SK = 'LOCK' as const;

const lockEntity = defineEntity('DB_MIGRATE_LOCK', {
  description: 'The migration lock, present while a run is in progress',
  attributes: {
    /** The actor id that holds the lock. */
    actor: { type: 'string' },
    /** ISO timestamp the lock was taken. */
    acquiredAt: { type: 'string' },
    /** Unique per run; release is conditional on it still matching. */
    runId: { type: 'string' },
  },
  key: { PK: LEDGER_PK, SK: LOCK_SK },
  audit: false,
});

/**
 * The lock row: a single item whose mere presence in the `DB_MIGRATE` partition
 * means a run is in progress. Carries who took it and when, so a stale lock left
 * by a crashed run can be attributed before it is force-cleared, plus a `runId`
 * unique to the run that took it, so a run only ever releases its own lock. Its own `type`
 * discriminator (`DB_MIGRATE_LOCK`) lets `readLedger` tell it apart from ledger rows.
 */
export type LockAttrs = StoredRow<typeof lockEntity, LedgerActor>;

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
 * Take the lock with `create`, which fails if the row already exists. If another
 * run holds it, this rejects with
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
    await client.lock.create({ actor: actorId, acquiredAt, runId });
    return runId;
  } catch (error) {
    if (isConditionFailure(error)) {
      // Best-effort read of who holds it, to make the error actionable.
      const held = await client.lock.get({}).catch(() => undefined);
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
 * Any other failure of the delete (throttling, network) propagates to the caller.
 */
export const releaseLock = async (
  client: LockClient,
  runId: string,
  logger: MigrationLogger,
): Promise<void> => {
  const released = await client.lock.delete({}, { where: { equals: { runId } } });
  if (released) return;
  // Only to name the holder, so a failed read must not look like a failed release:
  // that error advises `unlock --force`, which would clear the other run's lock.
  const current = await client.lock.get({}, { consistent: true }).catch(() => undefined);
  logger.warn(
    current
      ? `Migration lock is now held by another run (${current.actor} since ${current.acquiredAt}); ` +
          `it was force-unlocked during this run. Leaving it in place.`
      : `Migration lock no longer belongs to this run: it was force-unlocked during it. ` +
          `Nothing to release. If another run has taken it, that lock is left in place.`,
  );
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
  const removed = await client.lock.delete({});
  return removed !== undefined;
};
