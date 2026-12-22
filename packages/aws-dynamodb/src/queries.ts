import { type DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { decodeAfter, encodeNext, type InvalidAfterError, type PageContext } from './after.js';
import type { EntityDefinition, NamedQuery, QueryConfig } from './definition.js';
import { recoverKeyAttributes } from './recover.js';
import { fillTemplate, keyNames, type Values } from './requests.js';
import type { StoredRow } from './rows.js';

const DEFAULT_MAX = 10_000;

interface ReadOptions {
  /** Reverses the order, which is otherwise ascending by sort key. */
  newestFirst?: boolean;
}

export interface QueryOptions extends ReadOptions {
  /** Stops after this many items. */
  limit?: number;
  /**
   * The most items to read without a `limit`: finding more is an error, so that
   * part of the data is never mistaken for all of it. Defaults to 10,000.
   */
  max?: number;
}

export interface PageOptions extends ReadOptions {
  /** The number of items on the page. Only the last page has fewer. */
  limit: number;
  /**
   * The `next` of the page before, read with the same parameters and order.
   * One from another query, order or partition, or outside this range, throws
   * an {@link InvalidAfterError} before any request.
   */
  after?: string;
}

export interface Page<T> {
  items: T[];
  /**
   * Pass this as `after` to read the next page. `undefined` at the end, though
   * the last page can be empty.
   *
   * It's safe to put in a URL, but it is **encoded, not encrypted**: anyone who
   * has it can read the last item's keys. Don't send it to someone who
   * shouldn't see what's in them, such as another user's email address.
   */
  next: string | undefined;
}

type Consistency<IsOnKey> = IsOnKey extends true
  ? {
      /** Sees every write that finished before the query began. Not possible on an index. */
      consistent?: boolean;
    }
  : { consistent?: never };

type NoParams = Record<string, never>;

/** A query's own method, and `.page()`. */
interface QueryMethod<T, Params, IsOnKey> {
  /** Reads every match, in sort key order, unless given a `limit`. */
  (
    ...args: [keyof Params] extends [never]
      ? [params?: NoParams, options?: QueryOptions & Consistency<IsOnKey>]
      : [params: Params, options?: QueryOptions & Consistency<IsOnKey>]
  ): Promise<T[]>;
  /**
   * Reads one page of matches, in sort key order.
   *
   * ```ts
   * const { items, next } = await db.Order.forCustomer.page({ customerId }, { limit: 50, after });
   * ```
   */
  page: (
    params: [keyof Params] extends [never] ? NoParams : Params,
    options: PageOptions & Consistency<IsOnKey>,
  ) => Promise<Page<T>>;
}

/** An entity's named queries. */
export type EntityQueries<D, Actor extends object> =
  D extends EntityDefinition<string, object, string, boolean, string, infer Queries>
    ? {
        [Name in keyof Queries]: Queries[Name] extends NamedQuery<infer Params, infer IsOnKey>
          ? QueryMethod<StoredRow<D, Actor>, Params, IsOnKey>
          : never;
      }
    : never;

/** Orders two strings as DynamoDB does, by their UTF-8 bytes. */
const compareKeys = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

/** A query's condition on the sort key, filled in: as an expression, and as a check of one key. */
const sortKeyCondition = (
  { begins, equals, between }: QueryConfig,
  fill: (template: string) => string,
): { clause?: string; values: Values; accepts: PageContext['accepts']; range?: [string, string] } => {
  if (begins !== undefined) {
    const prefix = fill(begins);
    return {
      clause: 'begins_with(#sk, :sk)',
      values: { ':sk': prefix },
      accepts: (sortKey) => sortKey.startsWith(prefix),
    };
  }
  if (equals !== undefined) {
    const value = fill(equals);
    return {
      clause: '#sk = :sk',
      values: { ':sk': value },
      accepts: (sortKey) => sortKey === value,
    };
  }
  if (between !== undefined) {
    const [from, to] = [fill(between[0]), fill(between[1])];
    return {
      clause: '#sk BETWEEN :from AND :to',
      values: { ':from': from, ':to': to },
      accepts: (sortKey) => compareKeys(from, sortKey) <= 0 && compareKeys(sortKey, to) <= 0,
      range: [from, to],
    };
  }
  return { values: {}, accepts: () => true };
};

const queryParams = (entity: EntityDefinition, query: QueryConfig, params: Values) => {
  const fill = (template: string) => fillTemplate(entity, template, params);
  const { index } = query;
  const templates = index === 'key' ? entity.key : entity.indexes[index]!;
  const names = keyNames(index);
  const partition = fill(templates.PK);
  const { clause, values, accepts, range } = sortKeyCondition(query, fill);
  return {
    partition,
    accepts,
    range,
    input: {
      IndexName: index === 'key' ? undefined : index,
      KeyConditionExpression: clause ? `#pk = :pk AND ${clause}` : '#pk = :pk',
      ExpressionAttributeNames: {
        '#pk': names.PK,
        ...(clause ? { '#sk': names.SK } : {}),
      },
      ExpressionAttributeValues: { ':pk': partition, ...values },
    },
  };
};

/** Options for one read. Finding more than `max` items is an error. */
interface ReadLimits extends ReadOptions {
  consistent?: boolean;
  limit?: number;
  max?: number;
  startKey?: Values;
}

export const createQueries = (
  { doc, tableName }: { doc: DynamoDBDocumentClient; tableName: string },
  entity: EntityDefinition,
) => {
  const createQuery = (name: string, query: QueryConfig) => {
    const label = `${entity.type}.${name}`;
    const assertPositiveInteger = (option: string, value: number) => {
      if (!Number.isInteger(value) || value < 1) {
        throw new RangeError(`${label}: ${option} must be a positive integer, got ${value}`);
      }
    };

    /** Reads until it has `limit` items or there are no more. */
    const read = async (
      input: ReturnType<typeof queryParams>['input'],
      { newestFirst = false, consistent, limit, max = Infinity, startKey }: ReadLimits,
    ) => {
      const items: Values[] = [];
      let lastKey = startKey;
      do {
        const result = await doc.send(
          new QueryCommand({
            TableName: tableName,
            ...input,
            ScanIndexForward: !newestFirst,
            ConsistentRead: consistent,
            ExclusiveStartKey: lastKey,
            // DynamoDB also stops at 1 MB, so it can return fewer items than this.
            Limit: limit === undefined ? undefined : limit - items.length,
          }),
        );
        items.push(...(result.Items ?? []).map((item) => recoverKeyAttributes(entity, item)));
        if (items.length > max) {
          throw new Error(
            `${label}: found more than ${max} items. Read a page at a time with .page(), set a limit, or raise max`,
          );
        }
        lastKey = result.LastEvaluatedKey;
      } while (lastKey && (limit === undefined || items.length < limit));
      return { items, lastKey };
    };

    const readAll = async (
      params: Values = {},
      { newestFirst, consistent, limit, max = DEFAULT_MAX }: QueryOptions & Consistency<true> = {},
    ) => {
      if (limit !== undefined) assertPositiveInteger('limit', limit);
      assertPositiveInteger('max', max);
      const { input } = queryParams(entity, query, params);
      const limits = limit === undefined ? { max } : { limit };
      const { items } = await read(input, { newestFirst, consistent, ...limits });
      return items;
    };

    const page = async (
      params: Values,
      { newestFirst = false, limit, after, consistent }: PageOptions & Consistency<true>,
    ): Promise<Page<Values>> => {
      assertPositiveInteger('limit', limit);
      const { input, partition, accepts, range } = queryParams(entity, query, params);
      const context = { query: label, index: query.index, newestFirst, partition, accepts };
      const startKey = after === undefined ? undefined : decodeAfter(context, after);
      // DynamoDB refuses to start from the end of a range on the table, where nothing can follow.
      const end = range?.[newestFirst ? 0 : 1];
      if (query.index === 'key' && startKey && startKey.SK === end) return { items: [], next: undefined };
      const { items, lastKey } = await read(input, { newestFirst, consistent, limit, startKey });
      return { items, next: lastKey && encodeNext(context, lastKey) };
    };

    return Object.assign(readAll, { page });
  };
  return Object.fromEntries(
    Object.entries(entity.queries).map(([name, query]) => [name, createQuery(name, query)]),
  );
};
