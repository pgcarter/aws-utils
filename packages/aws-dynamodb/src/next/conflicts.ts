import { setTimeout as delay } from 'node:timers/promises';

const MAX_ATTEMPTS = 5;
const BACKOFF_MS = 20;

/** Whether a running transaction holds the item. The AWS SDK doesn't retry this itself. */
const isConflict = (error: unknown): boolean =>
  error instanceof Error && error.name === 'TransactionConflictException';

/** Sends a write, trying again after a random, growing delay while a transaction holds the item. */
export const retryConflicts = async <T>(send: () => Promise<T>): Promise<T> => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await send();
    } catch (error) {
      if (!isConflict(error) || attempt === MAX_ATTEMPTS) throw error;
    }
    await delay(Math.random() * BACKOFF_MS * 2 ** attempt);
  }
};
