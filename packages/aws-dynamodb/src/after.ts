import type { QueryConfig } from './definition.js';
import { keyNames } from './requests.js';

/**
 * Thrown before any request when a page's `after` isn't a `next` of the same
 * query, order and partition, or is outside its range. It usually means a client
 * sent a stale or altered value, so an API can answer it with a 400.
 */
export class InvalidAfterError extends Error {
  constructor(query: string) {
    super(
      `${query}: "after" must be the "next" of an earlier page, read with the same parameters and order`,
    );
    this.name = 'InvalidAfterError';
  }
}

/** The query being read, as far as it matters for continuing it. */
export interface PageContext {
  /** Entity type and query name. */
  query: string;
  index: QueryConfig['index'];
  newestFirst: boolean;
  partition: string;
  /** Whether the query's condition accepts a sort key. */
  accepts: (sortKey: string) => boolean;
}

/** DynamoDB's limits on the size of a key, in bytes. */
const MAX_BYTES = { PK: 2048, SK: 1024 };

/** The attributes DynamoDB continues from: the table's key and, on an index, the index's too. */
const startKeyNames = (index: PageContext['index']) => [
  ...new Set([...Object.values(keyNames('key')), ...Object.values(keyNames(index))]),
];

const isKeyValue = (name: string, value: unknown): value is string =>
  typeof value === 'string' &&
  value !== '' &&
  Buffer.byteLength(value) <= MAX_BYTES[name.endsWith('PK') ? 'PK' : 'SK'];

/** Encodes, but doesn't encrypt, where a page ended: `[query, newestFirst, ...key values]`. */
export const encodeNext = (
  { query, index, newestFirst }: PageContext,
  lastKey: Record<string, unknown>,
): string => {
  const values = startKeyNames(index).map((name) => lastKey[name]);
  return Buffer.from(JSON.stringify([query, newestFirst, ...values])).toString('base64url');
};

const parse = (after: unknown): unknown[] => {
  try {
    const value: unknown = JSON.parse(Buffer.from(String(after), 'base64url').toString());
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
};

/** The key to continue from, or an {@link InvalidAfterError}. */
export const decodeAfter = (context: PageContext, after: unknown): Record<string, string> => {
  const names = startKeyNames(context.index);
  const [, , ...values] = parse(after);
  const key = Object.fromEntries(names.map((name, i) => [name, values[i]]));
  const { PK, SK } = keyNames(context.index);
  const isValid =
    names.every((name) => isKeyValue(name, key[name])) &&
    // Checks the query, the order and that nothing was added, as each value has one encoding.
    encodeNext(context, key) === after &&
    key[PK] === context.partition &&
    context.accepts(key[SK] as string);
  if (!isValid) throw new InvalidAfterError(context.query);
  return key as Record<string, string>;
};
