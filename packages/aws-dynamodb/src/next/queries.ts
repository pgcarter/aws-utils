import { type DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { EntityDefinition, NamedQuery, QueryConfig } from './definition.js';
import { fillTemplate, type Values } from './requests.js';
import type { StoredRow } from './rows.js';

const DEFAULT_MAX = 10_000;

export interface QueryOptions {
  /** Reverses the order, which is otherwise ascending by sort key. */
  newestFirst?: boolean;
  /** Stops after this many items. */
  limit?: number;
  /**
   * The most items to read without a `limit`: finding more is an error, so that
   * part of the data is never mistaken for all of it. Defaults to 10,000.
   */
  max?: number;
}

type Options<IsOnKey> = QueryOptions &
  (IsOnKey extends true
    ? {
        /** Sees every write that finished before the query began. Not possible on an index. */
        consistent?: boolean;
      }
    : { consistent?: never });

/** An entity's named queries. Each reads every match, in sort key order, unless given a `limit`. */
export type EntityQueries<D, Actor extends object> =
  D extends EntityDefinition<string, object, string, boolean, string, infer Queries>
    ? {
        [Name in keyof Queries]: Queries[Name] extends NamedQuery<infer Params, infer IsOnKey>
          ? (
              ...args: [keyof Params] extends [never]
                ? [params?: Record<string, never>, options?: Options<IsOnKey>]
                : [params: Params, options?: Options<IsOnKey>]
            ) => Promise<StoredRow<D, Actor>[]>
          : never;
      }
    : never;

const keyCondition = (
  entity: EntityDefinition,
  { index, begins, equals, between }: QueryConfig,
  params: Values,
) => {
  const fill = (template: string) => fillTemplate(entity, template, params);
  const templates = index === 'key' ? entity.key : entity.indexes[index]!;
  const prefix = index === 'key' ? '' : index;
  const names: Record<string, string> = { '#pk': `${prefix}PK` };
  const values: Values = { ':pk': fill(templates.PK) };
  const clauses = ['#pk = :pk'];
  if (begins !== undefined) {
    clauses.push('begins_with(#sk, :sk)');
    values[':sk'] = fill(begins);
  } else if (equals !== undefined) {
    clauses.push('#sk = :sk');
    values[':sk'] = fill(equals);
  } else if (between !== undefined) {
    clauses.push('#sk BETWEEN :from AND :to');
    values[':from'] = fill(between[0]);
    values[':to'] = fill(between[1]);
  }
  if (clauses.length > 1) names['#sk'] = `${prefix}SK`;
  return {
    IndexName: index === 'key' ? undefined : index,
    KeyConditionExpression: clauses.join(' AND '),
    ExpressionAttributeNames: names,
    ExpressionAttributeValues: values,
  };
};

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

    return async (
      params: Values = {},
      { newestFirst = false, limit, max = DEFAULT_MAX, consistent }: Options<true> = {},
    ) => {
      if (limit !== undefined) assertPositiveInteger('limit', limit);
      assertPositiveInteger('max', max);
      const condition = keyCondition(entity, query, params);
      const items: Values[] = [];
      let ExclusiveStartKey: Values | undefined;
      do {
        const page = await doc.send(
          new QueryCommand({
            TableName: tableName,
            ...condition,
            ScanIndexForward: !newestFirst,
            ConsistentRead: consistent,
            ExclusiveStartKey,
            // DynamoDB stops at 1 MB, so a page can hold fewer items than this.
            Limit: limit === undefined ? undefined : limit - items.length,
          }),
        );
        items.push(...(page.Items ?? []));
        if (limit === undefined && items.length > max) {
          throw new Error(`${label}: found more than ${max} items. Set a limit, or raise max`);
        }
        ExclusiveStartKey = page.LastEvaluatedKey;
      } while (ExclusiveStartKey && (limit === undefined || items.length < limit));
      return items;
    };
  };
  return Object.fromEntries(
    Object.entries(entity.queries).map(([name, query]) => [name, createQuery(name, query)]),
  );
};
