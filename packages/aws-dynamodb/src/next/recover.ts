import type { AttributeDefinition, EntityDefinition } from './definition.js';
import { PLACEHOLDER, placeholders, type Values } from './requests.js';

const escape = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');

/** The text an attribute can have in a key, taking as much of the key as it can or as little. */
const patternOf = (type: AttributeDefinition['type'] | undefined, isGreedy: boolean): string => {
  const quantifier = isGreedy ? '+' : '+?';
  if (type === 'number') return `[0-9.e+-]${quantifier}`;
  const texts =
    type === 'boolean'
      ? ['true', 'false']
      : typeof type === 'object' && 'oneOf' in type
        ? type.oneOf.map(String)
        : undefined;
  if (!texts) return `[^]${quantifier}`;
  const shortestFirst = texts.toSorted((a, b) => a.length - b.length).map(escape);
  return (isGreedy ? shortestFirst.toReversed() : shortestFirst).join('|');
};

/** Splits a key by its template, given the attributes already known. */
const split = (
  entity: EntityDefinition,
  template: string,
  { key, known, isGreedy }: { key: string; known: Values; isGreedy: boolean },
): Record<string, string> | undefined => {
  const names: string[] = [];
  const pattern = template.split(PLACEHOLDER).map((piece, i) => {
    if (i % 2 === 0) return escape(piece);
    if (known[piece] !== undefined) return escape(String(known[piece]));
    if (names.includes(piece)) return `\\${names.indexOf(piece) + 1}`;
    names.push(piece);
    return `(${patternOf(entity.attributes[piece]?.type, isGreedy)})`;
  });
  const match = new RegExp(`^${pattern.join('')}$`).exec(key);
  return match ? Object.fromEntries(names.map((name, i) => [name, match[i + 1]!])) : undefined;
};

/** A key's text as the attribute's own type, or `undefined` if that would build a different key. */
const valueOf = (type: AttributeDefinition['type'] | undefined, text: string): unknown => {
  if (type === 'number') return String(Number(text)) === text ? Number(text) : undefined;
  if (type === 'boolean') return text === 'true';
  if (typeof type === 'object' && 'oneOf' in type) return type.oneOf.find((value) => String(value) === text);
  return text;
};

/**
 * Fills in attributes that an older item has only in its `PK` and `SK`. A key
 * that can be split more than one way is left alone, as is an item of another
 * entity type.
 */
export const recoverKeyAttributes = (entity: EntityDefinition, item: Values): Values => {
  const isComplete = placeholders(entity.key).every((name) => item[name] !== undefined);
  if (isComplete || item.type !== entity.type) return item;
  const row = { ...item };
  // What one key gives can settle how to split the other, so the first is tried again.
  for (const name of ['PK', 'SK', 'PK'] as const) {
    const key = item[name];
    if (typeof key !== 'string') continue;
    // The first and last of every possible split. If they're the same there's only one.
    const [longest, shortest] = [true, false].map((isGreedy) =>
      split(entity, entity.key[name], { key, known: row, isGreedy }),
    );
    if (!longest || JSON.stringify(longest) !== JSON.stringify(shortest)) continue;
    for (const [attribute, text] of Object.entries(longest)) {
      const value = valueOf(entity.attributes[attribute]?.type, text);
      if (value !== undefined) row[attribute] = value;
    }
  }
  return row;
};
