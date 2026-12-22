import type { AppClient } from '../../fixtures.js';

// Idempotent: only writes a status to users that lack one, so a retry over
// already-transformed items is a no-op. Reads a page at a time, as a migration
// over a large partition should.
export const up = async ({ db }: { db: AppClient }): Promise<void> => {
  let after: string | undefined;
  do {
    const { items, next } = await db.user.all.page({}, { limit: 2, after });
    for (const user of items) {
      if (user.status === undefined) {
        await db.user.update({ userId: user.userId }, { status: 'active' });
      }
    }
    after = next;
  } while (after);
};
