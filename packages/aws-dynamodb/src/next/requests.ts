import { type AuditPayload, buildUpdateExpression } from '../updateExpression.js';
import { type AnyWhere, buildCondition } from './condition.js';
import type { EntityDefinition, KeyTemplates } from './definition.js';

export type Values = Record<string, unknown>;

export interface ConditionOptions {
  where?: AnyWhere;
}

/** What callers can ask of a write besides the attributes to set. */
export interface WriteOptions extends ConditionOptions {
  add?: Values;
  remove?: readonly string[];
}

/** One item's write, with every stored attribute worked out. */
export interface ItemWrite {
  Key: { PK: string; SK: string };
  set: Values;
  add?: Values;
  remove?: readonly string[];
  condition: ExpressionParts & { ConditionExpression: string };
}

interface ExpressionParts {
  ExpressionAttributeNames?: Record<string, string>;
  ExpressionAttributeValues?: Values;
}

export const PLACEHOLDER = /\{([^}]*)\}/g;

export const placeholders = ({ PK, SK }: KeyTemplates): string[] =>
  [...`${PK}${SK}`.matchAll(PLACEHOLDER)].map((match) => match[1]!);

const isAbsent = (value: unknown): value is null | undefined => value === undefined || value === null;

/** Fills in a template, throwing if an attribute it needs is missing or empty. */
export const fillTemplate = (entity: EntityDefinition, template: string, values: Values) =>
  template.replace(PLACEHOLDER, (_, name: string) => {
    const value = values[name];
    if (isAbsent(value) || value === '') {
      throw new Error(`${entity.type}: key attribute "${name}" is missing or empty`);
    }
    return String(value);
  });

/** Builds a table or index key. */
export const fillKey = (entity: EntityDefinition, { PK, SK }: KeyTemplates, values: Values) => ({
  PK: fillTemplate(entity, PK, values),
  SK: fillTemplate(entity, SK, values),
});

/** Drops anything the entity doesn't declare, including what the library manages. */
const declaredAttributes = (entity: EntityDefinition, row: Values): Values =>
  Object.fromEntries(Object.entries(row).filter(([name]) => Object.hasOwn(entity.attributes, name)));

/** The attributes that hold the keys of the table (`key`) or an index. */
export const keyNames = (index: string) =>
  index === 'key' ? { PK: 'PK', SK: 'SK' } : { PK: `${index}PK`, SK: `${index}SK` };

/** An index's keys, under the attribute names they're stored as. */
const storedIndexKeys = (index: string, { PK, SK }: { PK: string; SK: string }) => ({
  [keyNames(index).PK]: PK,
  [keyNames(index).SK]: SK,
});

/** Every index's keys, leaving out a sparse index the item has too few attributes for. */
const indexKeys = (entity: EntityDefinition, row: Values): Values => {
  const keys: Values = {};
  for (const [index, templates] of Object.entries(entity.indexes)) {
    if (templates.sparse && placeholders(templates).some((name) => isAbsent(row[name]))) continue;
    Object.assign(keys, storedIndexKeys(index, fillKey(entity, templates, row)));
  }
  return keys;
};

/**
 * What a write to an item that may already exist does to its index keys.
 *
 * The stored item isn't read, so an index's keys can only be rebuilt from the
 * write itself. A write that changes some of the attributes they're built from
 * but not all is refused, because the keys would no longer match the item.
 */
const indexChanges = (
  entity: EntityDefinition,
  { key, written, removed }: { key: Values; written: Values; removed: ReadonlySet<string> },
) => {
  const keyNames = placeholders(entity.key);
  // Only the key itself can be trusted: `key` may be a stored row that is out of date.
  const known = { ...written, ...Object.fromEntries(keyNames.map((name) => [name, key[name]])) };
  const set: Values = {};
  const remove: string[] = [];
  for (const [index, templates] of Object.entries(entity.indexes)) {
    const needed = placeholders(templates);
    const missing = needed.find((name) => known[name] === undefined);
    if (needed.some((name) => removed.has(name))) {
      remove.push(...Object.keys(storedIndexKeys(index, templates)));
    } else if (missing === undefined) {
      Object.assign(set, storedIndexKeys(index, fillKey(entity, templates, known)));
    } else {
      const changed = needed.find((name) => !keyNames.includes(name) && written[name] !== undefined);
      if (changed) {
        const hint = entity.attributes[missing]?.optional
          ? `. If the item has no "${missing}", pass remove: ["${missing}"]`
          : '';
        throw new Error(
          `${entity.type}: writing "${changed}" also needs "${missing}", to rebuild the keys of ${index}${hint}`,
        );
      }
    }
  }
  return { set, remove };
};

/** The amounts to add, refusing any that can't be added to. */
const additions = (entity: EntityDefinition, add: Values, removed: ReadonlySet<string>): Values => {
  const keyNames = [entity.key, ...Object.values(entity.indexes)].flatMap(placeholders);
  const amounts = Object.entries(add).filter(([, amount]) => amount !== undefined);
  for (const [name] of amounts) {
    if (!Object.hasOwn(entity.attributes, name) || entity.attributes[name]!.type !== 'number') {
      throw new Error(`${entity.type}: can't add to "${name}", which is not a number`);
    }
    if (keyNames.includes(name)) {
      throw new Error(`${entity.type}: can't add to "${name}", which is part of a key`);
    }
    if (removed.has(name)) {
      throw new Error(`${entity.type}: can't both add to and remove "${name}"`);
    }
  }
  return Object.fromEntries(amounts);
};

const assertKeyUnchanged = (entity: EntityDefinition, key: Values, patch: Values) => {
  const changed = placeholders(entity.key).find(
    (name) => patch[name] !== undefined && patch[name] !== key[name],
  );
  if (changed) {
    throw new Error(`${entity.type}: key attribute "${changed}" can't be changed`);
  }
};

const assertNotSetAndAdded = (entity: EntityDefinition, patch: Values, add: Values = {}) => {
  const both = Object.keys(add).find((name) => add[name] !== undefined && patch[name] !== undefined);
  if (both) {
    throw new Error(`${entity.type}: can't both add to and set "${both}"`);
  }
};

/** A write to an item that may already exist, keeping its index keys in step. */
const merge = (
  entity: EntityDefinition,
  { key, attributes, canCreate }: { key: Values; attributes: Values; canCreate: boolean },
  { add = {}, remove = [], where }: WriteOptions,
): ItemWrite => {
  const Key = fillKey(entity, entity.key, key);
  const removed = new Set(remove);
  const added = additions(entity, add, removed);
  // DynamoDB allows only one change per attribute: adding or removing wins over writing.
  const written = Object.fromEntries(
    Object.entries(declaredAttributes(entity, attributes)).filter(
      ([name]) => !removed.has(name) && !Object.hasOwn(added, name),
    ),
  );
  const indexes = indexChanges(entity, { key, written, removed });
  return {
    Key,
    set: { ...written, ...indexes.set, ...(canCreate ? { type: entity.type } : {}) },
    add: added,
    remove: [...removed, ...indexes.remove],
    condition: buildCondition(entity.type, { where, canBeMissing: canCreate }),
  };
};

export const createWrite = (entity: EntityDefinition, row: Values): ItemWrite => ({
  Key: fillKey(entity, entity.key, row),
  set: { ...declaredAttributes(entity, row), ...indexKeys(entity, row), type: entity.type },
  condition: { ConditionExpression: 'attribute_not_exists(PK)' },
});

export const upsertWrite = (entity: EntityDefinition, row: Values, options: WriteOptions = {}) =>
  merge(entity, { key: row, attributes: row, canCreate: true }, options);

export const updateWrite = (
  entity: EntityDefinition,
  key: Values,
  patch: Values,
  options: WriteOptions = {},
) => {
  assertKeyUnchanged(entity, key, patch);
  assertNotSetAndAdded(entity, patch, options.add);
  return merge(entity, { key, attributes: patch, canCreate: false }, options);
};

/**
 * A write as DynamoDB takes it. Empty expressions aren't allowed, so if there's
 * nothing to change there's no `UpdateExpression`, only the condition.
 */
export const updateParams = (
  { Key, set, add, remove, condition }: ItemWrite,
  audit: AuditPayload | undefined,
) => {
  const { UpdateExpression, ...update } = buildUpdateExpression(set, remove, audit, add);
  return {
    Key,
    ...(UpdateExpression === '' ? {} : { UpdateExpression }),
    ConditionExpression: condition.ConditionExpression,
    ExpressionAttributeNames: {
      ...update.ExpressionAttributeNames,
      ...condition.ExpressionAttributeNames,
    },
    ExpressionAttributeValues: {
      ...update.ExpressionAttributeValues,
      ...condition.ExpressionAttributeValues,
    },
  };
};

/** Deletes an item as DynamoDB takes it. A missing one is fine, unless `where` needs it. */
export const deleteParams = (
  entity: EntityDefinition,
  key: Values,
  { where }: ConditionOptions = {},
) => ({
  Key: fillKey(entity, entity.key, key),
  ...buildCondition(entity.type, { where, canBeMissing: true }),
});

/** Checks an item as DynamoDB takes it, without changing it. */
export const checkParams = (
  entity: EntityDefinition,
  key: Values,
  { where }: ConditionOptions = {},
) => ({
  Key: fillKey(entity, entity.key, key),
  ...buildCondition(entity.type, { where }),
});
