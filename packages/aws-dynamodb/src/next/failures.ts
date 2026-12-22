import { setTimeout as delay } from 'node:timers/promises';
import type {
  ConditionalCheckFailedException,
  TransactionCanceledException,
} from '@aws-sdk/client-dynamodb';

const MAX_ATTEMPTS = 5;
const BACKOFF_MS = 20;

// These go by name, not `instanceof`, as the caller's DynamoDB client may come from another copy of the SDK.
export const isWriteConditionFailure = (error: unknown): error is ConditionalCheckFailedException =>
  error instanceof Error && error.name === 'ConditionalCheckFailedException';

/** Why each operation in a cancelled transaction failed, in order. Empty for any other error. */
const cancellationCodes = (error: unknown): (string | undefined)[] =>
  error instanceof Error && error.name === 'TransactionCanceledException'
    ? ((error as TransactionCanceledException).CancellationReasons ?? []).map(({ Code }) => Code)
    : [];

/**
 * Which operations in a rejected transaction failed their condition, as indexes
 * into the array given to `transact`. Empty for any other error.
 */
export const conditionFailureIndexes = (error: unknown): number[] =>
  cancellationCodes(error).flatMap((code, index) => (code === 'ConditionalCheckFailed' ? [index] : []));

/**
 * Whether a write, or any operation in a transaction, was rejected by its
 * condition: a `create` of an item that exists, an `update` or `check` of one
 * that doesn't, a transaction's `where`, or an item of another entity type.
 */
export const isConditionFailure = (error: unknown): boolean =>
  isWriteConditionFailure(error) || conditionFailureIndexes(error).length > 0;

/** Whether another transaction held an item. The AWS SDK doesn't retry this itself. */
const isConflict = (error: unknown): boolean =>
  (error instanceof Error && error.name === 'TransactionConflictException') ||
  cancellationCodes(error).includes('TransactionConflict');

/**
 * Sends a write or transaction, trying again after a random, growing delay if
 * another transaction holds an item. A failed condition is never tried again.
 */
export const retryConflicts = async <T>(send: () => Promise<T>): Promise<T> => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await send();
    } catch (error) {
      if (!isConflict(error) || isConditionFailure(error) || attempt === MAX_ATTEMPTS) throw error;
    }
    await delay(Math.random() * BACKOFF_MS * 2 ** attempt);
  }
};
