import type { Where } from './condition.js';
import type { AuditFields, EntityDefinition } from './definition.js';

/** An item as stored: its attributes, its entity type and any audit fields. */
export type StoredRow<D, Actor extends object> =
  D extends EntityDefinition<infer Type, infer Row, string, infer Audit>
    ? Row & { type: Type } & (Audit extends true ? AuditFields<Actor> : unknown)
    : never;

export type Row<D> = D extends EntityDefinition<string, infer R> ? R : never;

export type Key<D> =
  D extends EntityDefinition<string, infer R, infer K> ? Pick<R, K & keyof R> : never;

/** Any attributes but the key's, which can't change: that takes a delete and a create. */
export type Patch<D> =
  D extends EntityDefinition<string, infer R, infer K>
    ? Partial<Omit<R, K>> & { [Name in K]?: never }
    : never;

type OptionalKeys<T> = { [K in keyof T]-?: object extends Pick<T, K> ? K : never }[keyof T];

/** Attributes to delete from an item, even if the write also sets them. Only optional ones can be. */
export type Remove<D> = readonly OptionalKeys<Row<D>>[];

/**
 * Amounts to add to numeric attributes, atomically. An absent one counts from
 * zero. In an `upsert` the row's own value for the attribute is ignored, even if
 * that creates the item; an `update` can't both add to and set one.
 */
export type Add<D> =
  D extends EntityDefinition<string, infer R, string, boolean, infer Counter>
    ? { [Name in Counter]?: number } & { [Name in Exclude<keyof R, Counter>]?: never }
    : never;

/** What a write can do besides setting attributes. */
export interface Changes<D> {
  add?: Add<D>;
  remove?: Remove<D>;
}

export interface Conditional<D, Actor extends object> {
  /**
   * A condition on the stored item. If it fails nothing changes: a single write
   * resolves to `undefined`, and a transaction rejects.
   */
  where?: Where<StoredRow<D, Actor>>;
}

export interface Unconditional {
  where?: undefined;
}
