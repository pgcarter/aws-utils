import { DuplicateMigrationIdError } from './errors.js';

/**
 * A migration discovered on disk. {@link id} is the timestamp prefix (the
 * source of truth for identity and ordering); {@link name} is the full
 * filename as authored.
 */
export interface DiscoveredMigration {
  id: string;
  name: string;
}

// `<timestamp>__<description>.(ts|js)` — the part before the first `__` is the
// id, the whole filename is the human-facing name. We accept either extension
// so the same engine works against `.ts` sources (tsx) and pre-compiled `.js`
// (Lambda); see ADR-0002.
const MIGRATION_FILENAME = /^(.+?)__.+\.(?:ts|js)$/;

/**
 * Parse a migration filename into its id and name, or return `null` when the
 * filename does not match the `<timestamp>__<description>.(ts|js)` convention
 * (so non-migration files in the directory are ignored, not mis-applied).
 */
export const parseMigrationFilename = (filename: string): DiscoveredMigration | null => {
  const match = MIGRATION_FILENAME.exec(filename);
  if (!match) return null;
  return { id: match[1]!, name: filename };
};

/**
 * Turn a directory listing into the ordered set of migrations on disk: files
 * that match the convention, sorted ascending by id (timestamps sort
 * lexicographically). Non-matching files are dropped.
 *
 * Throws {@link DuplicateMigrationIdError} if two files share an id, so a
 * collision is caught before anything runs rather than after the second
 * migration has already changed data.
 */
export const discoverMigrations = (filenames: readonly string[]): DiscoveredMigration[] => {
  const discovered = filenames
    .map(parseMigrationFilename)
    .filter((m): m is DiscoveredMigration => m !== null)
    .sort((a, b) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );

  for (let i = 1; i < discovered.length; i++) {
    const id = discovered[i]!.id;
    if (discovered[i - 1]!.id === id) {
      throw new DuplicateMigrationIdError(
        id,
        discovered.filter((m) => m.id === id).map((m) => m.name),
      );
    }
  }
  return discovered;
};

/**
 * Pending = on disk − ledger: the discovered migrations whose id is not already
 * recorded as applied. Preserves the input (ascending) order.
 */
export const computePending = (
  discovered: readonly DiscoveredMigration[],
  appliedIds: ReadonlySet<string>,
): DiscoveredMigration[] => discovered.filter((m) => !appliedIds.has(m.id));

/**
 * The newest (lexicographically greatest) id in the ledger, or `null` when the
 * ledger is empty. Ids are timestamp prefixes, so lexicographic max is the most
 * recent applied migration.
 */
export const newestApplied = (appliedIds: ReadonlySet<string>): string | null => {
  let newest: string | null = null;
  for (const id of appliedIds) {
    if (newest === null || id > newest) newest = id;
  }
  return newest;
};

/**
 * The first pending migration that is older than the newest already-applied one
 * — an out-of-order merge that strict ordering refuses to apply. Returns `null`
 * when every pending migration is newer than the ledger's high-water mark (or
 * the ledger is empty). `pending` is assumed ascending, so the first offender is
 * the oldest.
 */
export const findOutOfOrder = (
  pending: readonly DiscoveredMigration[],
  appliedIds: ReadonlySet<string>,
): { migration: DiscoveredMigration; newestApplied: string } | null => {
  const newest = newestApplied(appliedIds);
  if (newest === null) return null;
  const offender = pending.find((m) => m.id < newest);
  return offender ? { migration: offender, newestApplied: newest } : null;
};
