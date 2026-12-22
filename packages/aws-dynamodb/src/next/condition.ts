import type { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';

const COMPARATORS = { eq: '=', ne: '<>', lt: '<', lte: '<=', gt: '>', gte: '>=' } as const;

type Operator = keyof typeof COMPARATORS;

type Comparison<Row> = {
  [Name in keyof Row & string]-?: {
    attribute: Name;
    /** Only strings and numbers have an order. */
    operator: [NonNullable<Row[Name]>] extends [string | number] ? Operator : 'eq' | 'ne';
    value: NonNullable<Row[Name]>;
    /** Also pass if the item has no such attribute. Otherwise that fails, even for `ne`. */
    orAbsent?: boolean;
  };
}[keyof Row & string];

/** What must be true of the stored item for a write to go ahead. Every part must pass. */
export interface Where<Row> {
  /** An attribute the item must not have. */
  absent?: keyof Row & string;
  /** Values the item must have. */
  equals?: Partial<Row>;
  /** Comparisons of the stored attribute (on the left) with a value. */
  compare?: readonly Comparison<Row>[];
}

/** A condition whose attributes are no longer checked against a row's type. */
export interface AnyWhere {
  absent?: string;
  equals?: Record<string, unknown>;
  compare?: readonly { attribute: string; operator: Operator; value: unknown; orAbsent?: boolean }[];
}

/**
 * The condition for writing one item. It always holds the item to the entity's
 * type, so a write can't change an item of another type at the same key.
 */
export const buildCondition = (
  entityType: string,
  { where = {}, canCreate = false }: { where?: AnyWhere; canCreate?: boolean },
) => {
  const names: Record<string, string> = { '#type': 'type' };
  const values: Record<string, unknown> = { ':type': entityType };
  const clauses = [canCreate ? '(attribute_not_exists(PK) OR #type = :type)' : '#type = :type'];

  const addComparison = (attribute: string, operator: Operator, value: unknown, orAbsent = false) => {
    if (value === undefined) {
      throw new Error(`${entityType}: the condition on "${attribute}" has no value`);
    }
    const [name, placeholder] = [`#c${clauses.length}`, `:c${clauses.length}`];
    names[name] = attribute;
    values[placeholder] = value;
    const comparison = `${name} ${COMPARATORS[operator]} ${placeholder}`;
    clauses.push(
      orAbsent
        ? `(attribute_not_exists(${name}) OR ${comparison})`
        : `(attribute_exists(${name}) AND ${comparison})`,
    );
  };

  if (where.absent !== undefined) {
    names['#absent'] = where.absent;
    clauses.push('attribute_not_exists(#absent)');
  }
  for (const [attribute, value] of Object.entries(where.equals ?? {})) {
    addComparison(attribute, 'eq', value);
  }
  for (const { attribute, operator, value, orAbsent } of where.compare ?? []) {
    addComparison(attribute, operator, value, orAbsent);
  }
  return {
    ConditionExpression: clauses.join(' AND '),
    ExpressionAttributeNames: names,
    ExpressionAttributeValues: values,
  };
};

/**
 * Whether a write was rejected by its condition: a `create` of an item that
 * exists, an `update` or `strict` delete of one that doesn't, or any write to an
 * item of another entity type.
 */
export const isConditionFailure = (error: unknown): error is ConditionalCheckFailedException =>
  error instanceof Error && error.name === 'ConditionalCheckFailedException';
