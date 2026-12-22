import { DB_METADATA } from '../syncMetadata.js';
import { canMatchSortKey } from './sortKeyMatch.js';

// These repeat types in ../index.ts instead of importing them. A type shared by both entry points is
// built into its own file, which can break `pnpm typecheck` after a build. The old copies go with the old client.
const INDEX_NAMES = ['GSI1', 'GSI2'] as const;

export type IndexName = (typeof INDEX_NAMES)[number];

export interface AuditFields<Actor extends object> {
  createdAt: string;
  createdBy: Actor;
  modifiedAt: string;
  modifiedBy: Actor;
}

const AUDIT_FIELDS = Object.keys({
  createdAt: true,
  createdBy: true,
  modifiedAt: true,
  modifiedBy: true,
} satisfies Record<keyof AuditFields<object>, true>);

/** Any TypeScript type an attribute can have beyond the built-in ones; see {@link opaque}. */
export interface Opaque<T = unknown> {
  /** The type's source text, for documentation. */
  opaque: string;
  /** Type-only carrier, never set at runtime. */
  readonly __type?: T;
}

/**
 * An attribute type the library passes through without looking inside, such as
 * a list or map: `opaque<string[]>('string[]')`.
 */
export const opaque = <T>(typeText: string): Opaque<T> => ({ opaque: typeText });

export type AttributeType =
  | 'string'
  | 'number'
  | 'boolean'
  | { oneOf: readonly (string | number | boolean)[] }
  | Opaque;

export interface AttributeDefinition {
  type: AttributeType;
  optional?: boolean;
}

export type Attributes = Record<string, AttributeDefinition>;

export interface KeyTemplates {
  PK: string;
  SK: string;
}

export interface IndexTemplates extends KeyTemplates {
  /** Items missing an attribute these templates use are left out of the index. */
  sparse?: boolean;
}

/** What every entity can do, so a query can't have these names. */
const OPERATION_NAMES = ['create', 'upsert', 'update', 'delete', 'get'] as const;

export type OperationName = (typeof OPERATION_NAMES)[number];

/**
 * A query on one partition of the table (`key`) or an index, with at most one
 * condition on the sort key. Its parameters are the attributes in the
 * partition's template and in the condition.
 */
export type QueryConfig = { index: 'key' | IndexName } & (
  | { begins?: undefined; equals?: undefined; between?: undefined }
  | { begins: string; equals?: undefined; between?: undefined }
  | { equals: string; begins?: undefined; between?: undefined }
  /** From and to, both inclusive. */
  | { between: readonly [string, string]; begins?: undefined; equals?: undefined }
);

export interface EntityConfig {
  attributes: Attributes;
  /** Key templates: literal text with `{attribute}` placeholders. */
  key: KeyTemplates;
  indexes?: { [I in IndexName]?: IndexTemplates };
  /** The entity's access patterns, which become methods of the client. */
  queries?: Record<string, QueryConfig>;
  /** Whether the client stamps `createdAt/By` and `modifiedAt/By`. Defaults to `true`. */
  audit?: boolean;
  description?: string;
}

type Simplify<T> = { [K in keyof T]: T[K] } & {};

type ValueOf<T> = T extends 'string'
  ? string
  : T extends 'number'
    ? number
    : T extends 'boolean'
      ? boolean
      : T extends { oneOf: readonly (infer V)[] }
        ? V
        : T extends Opaque<infer V>
          ? V
          : never;

/** Anything but a missing or literal `false` counts, in case the type was widened to `boolean`. */
type IsOptional<D extends AttributeDefinition> = D extends {
  type: unknown;
  optional?: false;
}
  ? false
  : true;

type OptionalNames<A extends Attributes> = {
  [K in keyof A]: IsOptional<A[K]> extends true ? K : never;
}[keyof A];

/** `boolean` if the config's `audit` was widened, so its rows don't promise audit fields. */
type AuditOf<T> = T extends false ? false : true;

/** The row an entity's attributes describe. */
export type RowOf<A extends Attributes> = Simplify<
  { -readonly [K in Exclude<keyof A, OptionalNames<A>>]: ValueOf<A[K]['type']> } & {
    -readonly [K in OptionalNames<A>]?: ValueOf<A[K]['type']>;
  }
>;

/** Names in a template's placeholders. A stray brace counts as a (wrong) name. */
type Placeholders<S extends string> = S extends `${string}{${infer Name}}${infer Rest}`
  ? Name | Placeholders<Rest>
  : S extends `${string}${'{' | '}'}${string}`
    ? S
    : never;

/**
 * A type nothing written in a config satisfies. An object, because intersecting
 * a string literal with another one gives `never`, which hides the reason.
 */
interface Problem<Reason extends string> {
  problem: Reason;
}

/** Names used in any of an entity's templates. */
type TemplateNames<C extends EntityConfig> =
  | Placeholders<C['key']['PK' | 'SK']>
  | {
      [I in keyof C['indexes']]: C['indexes'][I] extends KeyTemplates
        ? Placeholders<C['indexes'][I]['PK' | 'SK']>
        : never;
    }[keyof C['indexes']];

/** Attributes a write can add to: declared as `number`, and not part of a key. */
type CounterNames<C extends EntityConfig> = Exclude<
  {
    [K in keyof C['attributes']]: C['attributes'][K]['type'] extends 'number' ? K : never;
  }[keyof C['attributes']] &
    string,
  TemplateNames<C>
>;

type IndexesOf<C> = C extends { indexes: infer Indexes } ? Indexes : object;

type QueriesOf<C> = C extends { queries: infer Queries } ? Queries : object;

type QueryNames<C extends EntityConfig, Q> = Q extends { index: infer Index }
  ?
      | Placeholders<
          Index extends 'key'
            ? C['key']['PK']
            : (IndexesOf<C>[Index & keyof IndexesOf<C>] & KeyTemplates)['PK']
        >
      | (Q extends { begins: infer S extends string } ? Placeholders<S> : never)
      | (Q extends { equals: infer S extends string } ? Placeholders<S> : never)
      | (Q extends { between: readonly (infer S extends string)[] } ? Placeholders<S> : never)
  : never;

/** What a named query takes, and whether it reads the table's own key. */
export interface NamedQuery<Params extends object = object, IsOnKey extends boolean = boolean> {
  params: Params;
  isOnKey: IsOnKey;
}

type NamedQueries<C extends EntityConfig> = {
  [Name in keyof QueriesOf<C>]: NamedQuery<
    {
      [K in QueryNames<C, QueriesOf<C>[Name]> & keyof C['attributes']]: ValueOf<
        C['attributes'][K]['type']
      >;
    },
    QueriesOf<C>[Name] extends { index: 'key' } ? true : false
  >;
};

/** What's wrong with using an attribute in a template, or `never`. */
type PlaceholderProblem<Name extends string, A extends Attributes, Sparse> = Name extends keyof A
  ? A[Name]['type'] extends Opaque
    ? `"${Name}" is opaque, so it can't be part of a key`
    : IsOptional<A[Name]> extends true
      ? Sparse extends true
        ? never
        : `"${Name}" is optional, so it can only be part of a sparse index`
      : never
  : `"${Name}" is not an attribute`;

type CheckTemplate<S extends string, A extends Attributes, Sparse> = string extends S
  ? Problem<'a template must be a string literal, so its placeholders can be checked'>
  : [PlaceholderProblem<Placeholders<S>, A, Sparse>] extends [never]
    ? S
    : Problem<PlaceholderProblem<Placeholders<S>, A, Sparse>>;

type CheckTemplates<T extends IndexTemplates, A extends Attributes, Sparse> = {
  PK: CheckTemplate<T['PK'], A, Sparse>;
  SK: CheckTemplate<T['SK'], A, Sparse>;
};

/** Optional attributes are allowed, as a query's parameters are always required. */
type CheckQuery<C extends EntityConfig, Q> = {
  [K in keyof Q]: K extends 'index'
    ? Q[K] extends 'key' | keyof IndexesOf<C>
      ? Q[K]
      : Problem<"the entity doesn't have this index">
    : K extends 'begins' | 'equals'
      ? Q[K] extends string
        ? CheckTemplate<Q[K], C['attributes'], true>
        : Q[K]
      : K extends 'between'
        ? Q[K] extends readonly [infer From extends string, infer To extends string]
          ? readonly [
              CheckTemplate<From, C['attributes'], true>,
              CheckTemplate<To, C['attributes'], true>,
            ]
          : Q[K]
        : Problem<'not a query option'>;
};

type ManagedName<Audit> =
  | 'PK'
  | 'SK'
  | 'type'
  | `${IndexName}${'PK' | 'SK'}`
  | (Audit extends false ? never : keyof AuditFields<object>);

/** Turns a mistake in a config into a compile error at the place it was made. */
type CheckConfig<C extends EntityConfig> = {
  attributes: {
    [K in keyof C['attributes'] as K extends ManagedName<C['audit']>
      ? K
      : never]: Problem<`"${K & string}" is managed by the library`>;
  };
  key: CheckTemplates<C['key'], C['attributes'], false>;
  indexes?: {
    [I in keyof C['indexes']]: I extends IndexName
      ? C['indexes'][I] extends IndexTemplates
        ? CheckTemplates<C['indexes'][I], C['attributes'], C['indexes'][I]['sparse']>
        : C['indexes'][I]
      : Problem<'indexes are named GSI1 or GSI2'>;
  };
  queries?: {
    [Name in keyof QueriesOf<C>]: Name extends OperationName
      ? Problem<`"${Name}" is the name of an operation`>
      : CheckQuery<C, QueriesOf<C>[Name]>;
  };
} & {
  [K in Exclude<keyof C, keyof EntityConfig>]: Problem<'not an entity option'>;
};

/**
 * An entity definition: a plain value, so it can be written by hand with
 * {@link defineEntity} or generated. the `__` properties are
 * type-only carriers, never set at runtime.
 */
export interface EntityDefinition<
  TType extends string = string,
  TRow extends object = object,
  TKey extends string = string,
  TAudit extends boolean = boolean,
  TCounter extends string = string,
  TQueries extends object = object,
> {
  type: TType;
  description?: string;
  audit: TAudit;
  attributes: Attributes;
  key: KeyTemplates;
  indexes: { [I in IndexName]?: Required<IndexTemplates> };
  queries: Record<string, QueryConfig>;
  readonly __row?: TRow;
  readonly __key?: TKey;
  readonly __counter?: TCounter;
  readonly __queries?: TQueries;
}

/** Entities by the names a client gives them. */
export type Entities = Record<string, EntityDefinition>;

const MANAGED_NAMES = ['type', ...['', ...INDEX_NAMES].flatMap((index) => [`${index}PK`, `${index}SK`])];

const validateQuery = (
  name: string,
  query: QueryConfig,
  { attributes, key, indexes = {} }: EntityConfig,
) => {
  if (OPERATION_NAMES.some((operation) => operation === name)) return 'has the name of an operation';
  const templates = query.index === 'key' ? key : indexes[query.index];
  if (!templates) return `uses ${query.index}, which isn't one of its indexes`;
  const { begins, equals, between } = query;
  const conditions = [begins, equals, between].filter((condition) => condition !== undefined);
  if (conditions.length > 1) return 'has more than one condition';
  if (conditions.flat().includes('')) return 'has an empty condition';
  if (!canMatchSortKey(query, templates.SK, attributes)) {
    return `can never match ${query.index}'s sort key, "${templates.SK}"`;
  }
  return undefined;
};

const validate = (type: string, config: EntityConfig) => {
  const { attributes, key, indexes, queries, audit } = config;
  if (type === DB_METADATA) {
    throw new Error(`defineEntity: '${DB_METADATA}' is a reserved entity type`);
  }
  // syncMetadata deletes whatever it didn't write in this partition.
  if ([key, ...Object.values(indexes ?? {})].some(({ PK }) => PK === DB_METADATA)) {
    throw new Error(`defineEntity: '${DB_METADATA}' is a reserved partition key (in ${type})`);
  }
  const managedNames = audit === false ? MANAGED_NAMES : [...MANAGED_NAMES, ...AUDIT_FIELDS];
  const managed = managedNames.find((name) => Object.hasOwn(attributes, name));
  if (managed) {
    throw new Error(`defineEntity: "${managed}" is managed by the library (in ${type})`);
  }
  for (const [name, query] of Object.entries(queries ?? {})) {
    const problem = validateQuery(name, query, config);
    if (problem) throw new Error(`defineEntity: query "${name}" ${problem} (in ${type})`);
  }
};

/**
 * Defines an entity: its attributes, the key templates built from them, and its queries.
 *
 * ```ts
 * defineEntity('PORTFOLIO', {
 *   attributes: { userId: { type: 'string' }, portfolioId: { type: 'string' } },
 *   key: { PK: 'USER#{userId}', SK: 'PORTFOLIO#{portfolioId}' },
 *   queries: { forUser: { index: 'key', begins: 'PORTFOLIO#' } },
 * });
 * ```
 */
export const defineEntity = <const TType extends string, const C extends EntityConfig>(
  type: TType extends Uppercase<TType> ? TType : never,
  config: C & CheckConfig<C>,
): EntityDefinition<
  TType,
  RowOf<C['attributes']>,
  Placeholders<C['key']['PK' | 'SK']>,
  AuditOf<C['audit']>,
  CounterNames<C>,
  NamedQueries<C>
> => {
  const { attributes, key, indexes = {}, queries = {}, audit = true, description }: EntityConfig = config;
  validate(type, config);
  return {
    type,
    ...(description === undefined ? {} : { description }),
    audit: audit as AuditOf<C['audit']>,
    attributes,
    key,
    indexes: Object.fromEntries(
      Object.entries(indexes).map(([name, { PK, SK, sparse = false }]) => [name, { PK, SK, sparse }]),
    ),
    queries,
  };
};
