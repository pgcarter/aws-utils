import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';

export type IndexName = 'GSI1' | 'GSI2';

export interface BaseEntity<TPK extends string = string, TSK extends string = string> {
  PK: TPK;
  SK: TSK;
}

export type EntityKey<
  TPK extends string = string,
  TSK extends string = string,
> = BaseEntity<TPK, TSK>;

export type Entity<
  TType extends string = string,
  TPK extends string = string,
  TSK extends string = string,
> = BaseEntity<TPK, TSK> & { type: TType };

export type AuditFieldKey = 'createdAt' | 'createdBy' | 'modifiedAt' | 'modifiedBy';

export type AuditFields<Actor extends object> = {
  createdAt: string;
  createdBy: Actor;
  modifiedAt: string;
  modifiedBy: Actor;
};

/**
 * Fields every entity definition shares, old and template form alike. The
 * client and its types read only these. `__attrs` and `__indexes` are
 * type-only carriers and are never set at runtime.
 */
export interface EntityDefinitionBase<
  TType extends string = string,
  TAttrs extends BaseEntity = BaseEntity,
  TIndexes extends IndexName = never,
  TAudit extends boolean = true,
> {
  type: TType;
  audit: TAudit;
  readonly __attrs?: TAttrs;
  readonly __indexes?: TIndexes;
}

/** Definition produced by the type-parameter form of `defineEntity`. */
export interface EntityDefinition<
  TType extends string = string,
  TAttrs extends BaseEntity = BaseEntity,
  TIndexes extends IndexName = never,
  TAudit extends boolean = true,
> extends EntityDefinitionBase<TType, TAttrs, TIndexes, TAudit> {
  indexes: readonly TIndexes[];
}

/** Reserved PK value and entity type for the table's metadata registry. */
export const DB_METADATA = 'DB_METADATA';

/**
 * A key template: literal text with `{name}` placeholders (`{name:number}` for
 * a numeric part), or an array of such templates for a union key.
 */
export type KeyTemplate = string | readonly string[];

type PlaceholderType<P extends string> = P extends `${string}:number` ? number : string;

type ParseTemplate<S extends string> = S extends `${infer Pre}{${infer P}}${infer Rest}`
  ? `${Pre}${PlaceholderType<P>}${ParseTemplate<Rest>}`
  : S;

/** The key value type a template (or array of templates) describes. */
export type TemplateKey<T extends KeyTemplate> = T extends readonly string[]
  ? ParseTemplate<T[number]>
  : T extends string
    ? ParseTemplate<T>
    : never;

type PlaceholderName<P extends string> = P extends `${infer N}:number` ? N : P;

type TemplatePlaceholders<S extends string> = S extends `${string}{${infer P}}${infer Rest}`
  ? PlaceholderName<P> | TemplatePlaceholders<Rest>
  : never;

/** Placeholders in a template that name no attribute and aren't `_` labels. */
type UnknownPlaceholders<T extends KeyTemplate, TAttrs> = Exclude<
  TemplatePlaceholders<T extends readonly string[] ? T[number] : T & string>,
  (keyof TAttrs & string) | `_${string}`
>;

type CheckTemplates<T, TAttrs> = {
  [K in keyof T as T[K] extends KeyTemplate
    ? [UnknownPlaceholders<T[K], TAttrs>] extends [never]
      ? never
      : K
    : never]: T[K] extends KeyTemplate
    ? { unknownPlaceholder: UnknownPlaceholders<T[K], TAttrs> }
    : never;
};

/** Makes a placeholder naming no attribute a compile error at that template. */
type CheckConfig<TAttrs, C extends EntityConfig> = {
  keys: CheckTemplates<C['keys'], TAttrs>;
} & (C['indexes'] extends IndexTemplates
  ? { indexes: { [I in keyof C['indexes']]: CheckTemplates<C['indexes'][I], TAttrs> } }
  : unknown);

export interface KeyTemplates {
  PK: KeyTemplate;
  SK: KeyTemplate;
}

export interface IndexKeyTemplates extends KeyTemplates {
  /** Items may omit this index's key attributes, leaving them out of the index. */
  sparse?: boolean;
}

export type IndexTemplates = { [I in IndexName]?: IndexKeyTemplates };

export interface EntityConfig {
  keys: KeyTemplates;
  indexes?: IndexTemplates;
  audit?: boolean;
  description?: string;
}

type UnionToIntersection<U> = (U extends unknown ? (u: U) => void : never) extends (
  i: infer I,
) => void
  ? I
  : never;

type IndexKeyAttrs<I extends IndexName, T extends IndexKeyTemplates> = {
  [K in `${I}PK`]: TemplateKey<T['PK']>;
} & { [K in `${I}SK`]: TemplateKey<T['SK']> } extends infer A
  ? T['sparse'] extends true
    ? Partial<A>
    : A
  : never;

type ConfigIndexes<C extends EntityConfig> = keyof C['indexes'] & IndexName;

type IndexAttrs<C extends EntityConfig> = [ConfigIndexes<C>] extends [never]
  ? unknown
  : UnionToIntersection<
      {
        [I in ConfigIndexes<C>]: C['indexes'][I] extends IndexKeyTemplates
          ? IndexKeyAttrs<I, C['indexes'][I]>
          : never;
      }[ConfigIndexes<C>]
    >;

type Simplify<T> = { [K in keyof T]: T[K] } & {};

type TemplateAttrs<TAttrs extends object, C extends EntityConfig> = Simplify<
  TAttrs & {
    PK: TemplateKey<C['keys']['PK']>;
    SK: TemplateKey<C['keys']['SK']>;
  } & IndexAttrs<C>
>;

/** Runtime form of an index's templates, with `sparse` always present. */
type ResolvedIndexTemplates<T extends IndexTemplates | undefined> = {
  [I in keyof T & IndexName]: T[I] extends IndexKeyTemplates
    ? { PK: T[I]['PK']; SK: T[I]['SK']; sparse: T[I]['sparse'] extends true ? true : false }
    : never;
};

type ConfigAudit<C extends EntityConfig> = C['audit'] extends false ? false : true;

/** Definition produced by the template form of `defineEntity`. */
export interface TemplateEntityDefinition<
  TType extends string = string,
  TAttrs extends BaseEntity = BaseEntity,
  TIndexes extends IndexName = never,
  TAudit extends boolean = true,
  TKeys extends KeyTemplates = KeyTemplates,
  TIndexTemplates extends IndexTemplates = IndexTemplates,
> extends EntityDefinitionBase<TType, TAttrs, TIndexes, TAudit> {
  keys: TKeys;
  indexes: TIndexTemplates;
  description?: string;
}

const assertNotReserved = (type: string) => {
  if (type === DB_METADATA) {
    throw new Error(`defineEntity: '${DB_METADATA}' is a reserved entity type`);
  }
};

/**
 * Defines an entity from runtime key templates. The attribute type is the only
 * explicit type parameter; key attribute types are inferred from the templates.
 *
 * ```ts
 * defineEntity<PortfolioAttrs>()('PORTFOLIO', {
 *   keys: { PK: 'USER#{userId}', SK: 'PORTFOLIO#{portfolioId}' },
 * });
 * ```
 */
export function defineEntity<TAttrs extends object>(): <
  TType extends string,
  const C extends EntityConfig,
>(
  type: TType extends Uppercase<TType> ? TType : never,
  config: C & CheckConfig<TAttrs, C>,
) => TemplateEntityDefinition<
  TType,
  TemplateAttrs<TAttrs, C>,
  ConfigIndexes<C>,
  ConfigAudit<C>,
  C['keys'],
  ResolvedIndexTemplates<C['indexes']>
>;
/** @deprecated Type-parameter form; use `defineEntity<Attrs>()(type, config)`. */
export function defineEntity<
  TType extends string,
  TAttrs extends BaseEntity,
  const TIndexes extends readonly IndexName[] = readonly [],
  const TAudit extends boolean = true,
>(
  type: TType extends Uppercase<TType> ? TType : never,
  options?: { indexes?: TIndexes; audit?: TAudit },
): EntityDefinition<TType, TAttrs, TIndexes[number], TAudit>;
export function defineEntity(
  ...args: [] | [string, { indexes?: readonly IndexName[]; audit?: boolean }?]
): unknown {
  if (args.length === 0) {
    return (type: string, config: EntityConfig) => {
      assertNotReserved(type);
      return {
        type,
        audit: config.audit ?? true,
        keys: config.keys,
        indexes: Object.fromEntries(
          Object.entries(config.indexes ?? {}).map(([name, t]) => [
            name,
            { PK: t.PK, SK: t.SK, sparse: t.sparse ?? false },
          ]),
        ),
        ...(config.description === undefined ? {} : { description: config.description }),
      };
    };
  }
  const [type, options] = args;
  assertNotReserved(type);
  return {
    type,
    audit: options?.audit ?? true,
    indexes: options?.indexes ?? [],
  };
}

export type ResolvedEntity<D, Actor extends object> = D extends EntityDefinitionBase<
  infer T,
  infer A,
  IndexName,
  infer Audit
>
  ? A & { type: T } & (Audit extends true ? AuditFields<Actor> : object)
  : never;

type ForbiddenAuditKeys = { [K in AuditFieldKey]?: never };

type PutInput<D> = D extends EntityDefinitionBase<string, infer A, IndexName, infer Audit>
  ? Omit<A, AuditFieldKey> & (Audit extends true ? ForbiddenAuditKeys : object)
  : never;

type UpdatePatch<D> = D extends EntityDefinitionBase<string, infer A, IndexName, infer Audit>
  ? Omit<A, keyof BaseEntity | AuditFieldKey> &
      (Audit extends true ? ForbiddenAuditKeys : object)
  : never;

type UpdateInput<D> = D extends EntityDefinitionBase<string, infer A, IndexName, infer Audit>
  ? Partial<Omit<A, keyof BaseEntity | 'type' | AuditFieldKey>> &
      (Audit extends true ? ForbiddenAuditKeys : object)
  : never;

type OptionalKeys<T> = {
  [K in keyof T]-?: object extends Pick<T, K> ? K : never;
}[keyof T];

type RemovableKeys<D> = D extends EntityDefinitionBase<string, infer A, IndexName, boolean>
  ? OptionalKeys<Omit<A, keyof BaseEntity | 'type' | AuditFieldKey>> & string
  : never;

export type SkCondition =
  | { equals: string }
  | { beginsWith: string }
  | { between: [string, string] }
  | { lt: string }
  | { lte: string }
  | { gt: string }
  | { gte: string };

type BaseQueryParams = {
  sk?: SkCondition;
  /**
   * Maximum number of items to return: a positive integer, sent to DynamoDB as
   * `Limit`. Omit to read every matching item. Other values throw a `RangeError`.
   */
  limit?: number;
  /**
   * Sort-key traversal order, passed through as DynamoDB's `ScanIndexForward`.
   * `true` (the DynamoDB default) returns ascending sort-key order; `false`
   * returns descending. `limit` applies after ordering, so
   * `{ scanIndexForward: false, limit: 1 }` yields the item with the highest sort key.
   */
  scanIndexForward?: boolean;
};

type IndexQueryParams<A extends BaseEntity, I extends IndexName> = {
  [Idx in I]: {
    index: Idx;
    pk: NonNullable<A[`${Idx}PK` & keyof A]>;
  } & BaseQueryParams;
}[I];

export type QueryParams<D> = D extends EntityDefinitionBase<
  string,
  infer A,
  infer I,
  boolean
>
  ?
      | ({ index?: never; pk: A['PK'] } & BaseQueryParams)
      | IndexQueryParams<A, I>
  : never;

export type AnyEntityDefinition = EntityDefinitionBase<string, BaseEntity, IndexName, boolean>;

type DefKey<D> = D extends EntityDefinitionBase<string, infer A, IndexName, boolean>
  ? EntityKey<A['PK'], A['SK']>
  : never;

export type EntityOperations<D extends AnyEntityDefinition, Actor extends object> = {
  put: (entity: PutInput<D>) => Promise<ResolvedEntity<D, Actor>>;
  get: (key: DefKey<D>) => Promise<ResolvedEntity<D, Actor> | undefined>;
  pagedQuery: (params: QueryParams<D>) => Promise<ResolvedEntity<D, Actor>[]>;
  upsert: (key: DefKey<D>, patch: UpdatePatch<D>) => Promise<ResolvedEntity<D, Actor>>;
  update: (
    key: DefKey<D>,
    patch: UpdateInput<D>,
    remove?: readonly RemovableKeys<D>[],
  ) => Promise<ResolvedEntity<D, Actor>>;
  delete: {
    (key: DefKey<D>, options: { strict: true }): Promise<ResolvedEntity<D, Actor>>;
    (
      key: DefKey<D>,
      options?: { strict?: boolean },
    ): Promise<ResolvedEntity<D, Actor> | undefined>;
  };
};

export type DynamoClient<
  E extends Record<string, AnyEntityDefinition>,
  Actor extends object,
> = {
  [K in keyof E]: EntityOperations<E[K], Actor>;
};

export interface CreateDynamoClientOptions<
  E extends Record<string, AnyEntityDefinition>,
  Actor extends object,
> {
  tableName: string;
  entities: E;
  getActor: () => Actor | Promise<Actor>;
  client?: DynamoDBClient;
}

export interface UpdateExpressionResult {
  UpdateExpression: string;
  ExpressionAttributeNames: Record<string, string>;
  ExpressionAttributeValues?: Record<string, unknown>;
}

export interface AuditPayload {
  actor: object;
  now: string;
}

export const buildUpdateExpression = (
  patch: Record<string, unknown>,
  remove?: readonly string[],
  audit?: AuditPayload,
): UpdateExpressionResult => {
  const names: Record<string, string> = {};
  const values: Record<string, unknown> = {};
  const sets: string[] = [];
  const removes: string[] = [];
  let i = 0;
  for (const [attr, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    const nameKey = `#a${i}`;
    const valueKey = `:a${i}`;
    names[nameKey] = attr;
    values[valueKey] = value;
    sets.push(`${nameKey} = ${valueKey}`);
    i += 1;
  }
  for (const attr of remove ?? []) {
    const nameKey = `#a${i}`;
    names[nameKey] = attr;
    removes.push(nameKey);
    i += 1;
  }
  if (audit) {
    const auditFields: Array<readonly [string, unknown, boolean]> = [
      ['createdAt', audit.now, true],
      ['createdBy', audit.actor, true],
      ['modifiedAt', audit.now, false],
      ['modifiedBy', audit.actor, false],
    ];
    for (const [attr, value, ifNotExists] of auditFields) {
      const nameKey = `#a${i}`;
      const valueKey = `:a${i}`;
      names[nameKey] = attr;
      values[valueKey] = value;
      sets.push(
        ifNotExists
          ? `${nameKey} = if_not_exists(${nameKey}, ${valueKey})`
          : `${nameKey} = ${valueKey}`,
      );
      i += 1;
    }
  }
  const clauses: string[] = [];
  if (sets.length) clauses.push(`SET ${sets.join(', ')}`);
  if (removes.length) clauses.push(`REMOVE ${removes.join(', ')}`);
  return {
    UpdateExpression: clauses.join(' '),
    ExpressionAttributeNames: names,
    ExpressionAttributeValues: sets.length ? values : undefined,
  };
};

const buildKeyCondition = (
  pkAttr: string,
  skAttr: string,
  pk: string,
  sk: SkCondition | undefined,
) => {
  const names: Record<string, string> = { '#pk': pkAttr };
  const values: Record<string, unknown> = { ':pk': pk };
  let expr = '#pk = :pk';

  if (sk) {
    names['#sk'] = skAttr;
    if ('equals' in sk) {
      expr += ' AND #sk = :sk';
      values[':sk'] = sk.equals;
    } else if ('beginsWith' in sk) {
      expr += ' AND begins_with(#sk, :sk)';
      values[':sk'] = sk.beginsWith;
    } else if ('between' in sk) {
      expr += ' AND #sk BETWEEN :sk1 AND :sk2';
      values[':sk1'] = sk.between[0];
      values[':sk2'] = sk.between[1];
    } else if ('lt' in sk) {
      expr += ' AND #sk < :sk';
      values[':sk'] = sk.lt;
    } else if ('lte' in sk) {
      expr += ' AND #sk <= :sk';
      values[':sk'] = sk.lte;
    } else if ('gt' in sk) {
      expr += ' AND #sk > :sk';
      values[':sk'] = sk.gt;
    } else if ('gte' in sk) {
      expr += ' AND #sk >= :sk';
      values[':sk'] = sk.gte;
    }
  }

  return { expression: expr, names, values };
};

export const createDynamoClient = <
  E extends Record<string, AnyEntityDefinition>,
  Actor extends object,
>({
  tableName,
  entities,
  client,
  getActor,
}: CreateDynamoClientOptions<E, Actor>): DynamoClient<E, Actor> => {
  const doc = DynamoDBDocumentClient.from(client ?? new DynamoDBClient({}));

  const result = {} as DynamoClient<E, Actor>;
  for (const key of Object.keys(entities) as Array<keyof E>) {
    const def = entities[key]!;
    result[key] = {
      put: async (entity) => {
        const item: Record<string, unknown> = { ...entity, type: def.type };
        if (def.audit) {
          const actor = await getActor();
          const now = new Date().toISOString();
          item.createdAt = now;
          item.createdBy = actor;
          item.modifiedAt = now;
          item.modifiedBy = actor;
        }
        await doc.send(
          new PutCommand({
            TableName: tableName,
            Item: item,
            ConditionExpression: 'attribute_not_exists(PK)',
          }),
        );
        return item as ResolvedEntity<E[typeof key], Actor>;
      },
      get: async ({ PK, SK }) => {
        const { Item } = await doc.send(
          new GetCommand({ TableName: tableName, Key: { PK, SK } }),
        );
        return Item as ResolvedEntity<E[typeof key], Actor> | undefined;
      },
      update: async ({ PK, SK }, patch, remove) => {
        const { type: _type, ...userPatch } = patch as Record<string, unknown>;
        const audit = def.audit
          ? { actor: await getActor(), now: new Date().toISOString() }
          : undefined;
        const expr = buildUpdateExpression(userPatch, remove, audit);
        const { Attributes } = await doc.send(
          new UpdateCommand({
            TableName: tableName,
            Key: { PK, SK },
            UpdateExpression: expr.UpdateExpression,
            ConditionExpression: 'attribute_exists(PK)',
            ExpressionAttributeNames: expr.ExpressionAttributeNames,
            ExpressionAttributeValues: expr.ExpressionAttributeValues,
            ReturnValues: 'ALL_NEW',
          }),
        );
        return Attributes as ResolvedEntity<E[typeof key], Actor>;
      },
      upsert: async ({ PK, SK }, patch) => {
        const audit = def.audit
          ? { actor: await getActor(), now: new Date().toISOString() }
          : undefined;
        const expr = buildUpdateExpression({ ...patch, type: def.type }, undefined, audit);
        const { Attributes } = await doc.send(
          new UpdateCommand({
            TableName: tableName,
            Key: { PK, SK },
            UpdateExpression: expr.UpdateExpression,
            ExpressionAttributeNames: expr.ExpressionAttributeNames,
            ExpressionAttributeValues: expr.ExpressionAttributeValues,
            ReturnValues: 'ALL_NEW',
          }),
        );
        return Attributes as ResolvedEntity<E[typeof key], Actor>;
      },
      delete: (async (
        { PK, SK }: EntityKey,
        options?: { strict?: boolean },
      ) => {
        const strict = options?.strict === true;
        try {
          const { Attributes } = await doc.send(
            new DeleteCommand({
              TableName: tableName,
              Key: { PK, SK },
              ConditionExpression: strict
                ? 'attribute_exists(PK) AND #type = :type'
                : '#type = :type',
              ExpressionAttributeNames: { '#type': 'type' },
              ExpressionAttributeValues: { ':type': def.type },
              ReturnValues: 'ALL_OLD',
              ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
            }),
          );
          return Attributes as ResolvedEntity<E[typeof key], Actor>;
        } catch (error) {
          if (
            !strict &&
            error instanceof Error &&
            error.name === 'ConditionalCheckFailedException' &&
            !(error as { Item?: unknown }).Item
          ) {
            return undefined;
          }
          throw error;
        }
      }) as EntityOperations<E[typeof key], Actor>['delete'],
      pagedQuery: async ({ pk, sk, index, limit, scanIndexForward }) => {
        const pkAttr = index ? `${index}PK` : 'PK';
        const skAttr = index ? `${index}SK` : 'SK';
        if (limit !== undefined && !(Number.isInteger(limit) && limit >= 1)) {
          throw new RangeError(`pagedQuery: limit must be a positive integer, got ${limit}`);
        }
        const keyCond = buildKeyCondition(pkAttr, skAttr, pk, sk);

        const results: ResolvedEntity<E[typeof key], Actor>[] = [];
        let exclusiveStartKey: Record<string, unknown> | undefined;

        do {
          const { Items, LastEvaluatedKey } = await doc.send(
            new QueryCommand({
              TableName: tableName,
              IndexName: index,
              KeyConditionExpression: keyCond.expression,
              ExpressionAttributeNames: keyCond.names,
              ExpressionAttributeValues: keyCond.values,
              ExclusiveStartKey: exclusiveStartKey,
              ScanIndexForward: scanIndexForward,
              // A page can still stop short of Limit at DynamoDB's 1 MB cap; the
              // loop keeps paging until `limit` items are collected.
              Limit: limit === undefined ? undefined : limit - results.length,
            }),
          );

          for (const item of Items ?? []) {
            results.push(item as ResolvedEntity<E[typeof key], Actor>);
            if (limit !== undefined && results.length >= limit) return results;
          }

          exclusiveStartKey = LastEvaluatedKey;
        } while (exclusiveStartKey);

        return results;
      },
    };
  }
  return result;
};

/**
 * This package's version, read from its package.json (one level above both
 * `src/` and `dist/`). Read lazily so runtime code that never syncs, including
 * bundled Lambdas, never touches the filesystem. `unknown` if unreadable.
 */
const readLibraryVersion = async (): Promise<string> => {
  try {
    const { readFile } = await import('node:fs/promises');
    const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
    return pkg.name === '@bm8/aws-dynamodb' && typeof pkg.version === 'string'
      ? pkg.version
      : 'unknown';
  } catch {
    return 'unknown';
  }
};

/** Any definition produced by the template form of `defineEntity`. */
export type AnyTemplateEntityDefinition = TemplateEntityDefinition<
  string,
  BaseEntity,
  IndexName,
  boolean,
  KeyTemplates,
  IndexTemplates
>;

export interface SyncMetadataOptions<Actor extends object> {
  tableName: string;
  /** The same entities map given to `createDynamoClient` (template-form entities). */
  entities: Record<string, AnyTemplateEntityDefinition>;
  /** Recorded as `syncedBy` on the TABLE item. */
  getActor: () => Actor | Promise<Actor>;
  client?: DynamoDBClient;
}

/**
 * Writes the table's `DB_METADATA` partition from code: one `TABLE` item, one
 * `ENTITY#<TYPE>` item per entity and one `INDEX#<name>` item per GSI in use,
 * then deletes any other `DB_METADATA` item. Idempotent; needs Query, PutItem
 * and DeleteItem on the table. Call it explicitly, e.g. from a deploy script.
 */
export const syncMetadata = async <Actor extends object>({
  tableName,
  entities,
  getActor,
  client,
}: SyncMetadataOptions<Actor>): Promise<void> => {
  const defs = Object.values(entities);
  const seen = new Set<string>();
  for (const def of defs) {
    if (!def.keys || Array.isArray(def.indexes)) {
      throw new Error(
        `syncMetadata: entity '${def.type}' has no key templates; define it with defineEntity<Attrs>()(type, config)`,
      );
    }
    if (seen.has(def.type)) {
      throw new Error(`syncMetadata: entity type '${def.type}' appears more than once`);
    }
    seen.add(def.type);
  }

  const doc = DynamoDBDocumentClient.from(client ?? new DynamoDBClient({}));
  const indexNames = [...new Set(defs.flatMap((def) => Object.keys(def.indexes)))].sort();

  const items: Record<string, unknown>[] = [
    {
      SK: 'TABLE',
      tableName,
      indexes: indexNames,
      entityTypes: defs.map((def) => def.type),
      libraryVersion: await readLibraryVersion(),
      syncedAt: new Date().toISOString(),
      syncedBy: await getActor(),
    },
  ];

  for (const [clientKey, def] of Object.entries(entities)) {
    items.push({
      SK: `ENTITY#${def.type}`,
      entityType: def.type,
      clientKey,
      keys: { PK: def.keys.PK, SK: def.keys.SK },
      indexes: def.indexes,
      audit: def.audit,
      ...(def.description === undefined ? {} : { description: def.description }),
    });
  }

  for (const index of indexNames) {
    items.push({
      SK: `INDEX#${index}`,
      keySchema: [
        { AttributeName: `${index}PK`, KeyType: 'HASH' },
        { AttributeName: `${index}SK`, KeyType: 'RANGE' },
      ],
      usedBy: defs.flatMap((def) => {
        const t = def.indexes[index as IndexName];
        return t ? [{ entityType: def.type, PK: t.PK, SK: t.SK, sparse: t.sparse ?? false }] : [];
      }),
    });
  }

  for (const item of items) {
    await doc.send(
      new PutCommand({
        TableName: tableName,
        Item: { PK: DB_METADATA, type: DB_METADATA, ...item },
      }),
    );
  }

  const keep = new Set(items.map((item) => item.SK));
  let exclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const { Items, LastEvaluatedKey } = await doc.send(
      new QueryCommand({
        TableName: tableName,
        KeyConditionExpression: '#pk = :pk',
        ProjectionExpression: '#sk',
        ExpressionAttributeNames: { '#pk': 'PK', '#sk': 'SK' },
        ExpressionAttributeValues: { ':pk': DB_METADATA },
        ExclusiveStartKey: exclusiveStartKey,
      }),
    );
    for (const { SK } of Items ?? []) {
      if (keep.has(SK)) continue;
      await doc.send(new DeleteCommand({ TableName: tableName, Key: { PK: DB_METADATA, SK } }));
    }
    exclusiveStartKey = LastEvaluatedKey;
  } while (exclusiveStartKey);
};
