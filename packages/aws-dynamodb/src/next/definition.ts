import { DB_METADATA } from '../syncMetadata.js';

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

export interface EntityConfig {
  attributes: Attributes;
  /** Key templates: literal text with `{attribute}` placeholders. */
  key: KeyTemplates;
  indexes?: { [I in IndexName]?: IndexTemplates };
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
} & {
  [K in Exclude<keyof C, keyof EntityConfig>]: Problem<'not an entity option'>;
};

/**
 * An entity definition: a plain value, so it can be written by hand with
 * {@link defineEntity} or generated. `__row`, `__key` and `__counter` are type-only
 * carriers and are never set at runtime.
 */
export interface EntityDefinition<
  TType extends string = string,
  TRow extends object = object,
  TKey extends string = string,
  TAudit extends boolean = boolean,
  TCounter extends string = string,
> {
  type: TType;
  description?: string;
  audit: TAudit;
  attributes: Attributes;
  key: KeyTemplates;
  indexes: { [I in IndexName]?: Required<IndexTemplates> };
  readonly __row?: TRow;
  readonly __key?: TKey;
  readonly __counter?: TCounter;
}

/** Entities by the names a client gives them. */
export type Entities = Record<string, EntityDefinition>;

const MANAGED_NAMES = ['type', ...['', ...INDEX_NAMES].flatMap((index) => [`${index}PK`, `${index}SK`])];

const validate = (type: string, { attributes, key, indexes, audit }: EntityConfig) => {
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
};

/**
 * Defines an entity: its attributes, and the key templates built from them.
 *
 * ```ts
 * defineEntity('PORTFOLIO', {
 *   attributes: { userId: { type: 'string' }, portfolioId: { type: 'string' } },
 *   key: { PK: 'USER#{userId}', SK: 'PORTFOLIO#{portfolioId}' },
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
  CounterNames<C>
> => {
  const { attributes, key, indexes = {}, audit = true, description }: EntityConfig = config;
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
  };
};
