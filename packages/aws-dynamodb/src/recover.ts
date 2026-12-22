import type { AttributeType, EntityDefinition } from './definition.js';
import { placeholders, type Values } from './requests.js';
import { type Part, parseTemplate } from './templateParts.js';

/** No number is longer than this as text: `-1.2345678901234567e-300`. */
const MAX_NUMBER_LENGTH = 25;

const isNumberText = (text: string) => String(Number(text)) === text;

/** Where a part can end if it starts at `start`, or `undefined` if anywhere later will do. */
const endsOf = (part: Part, key: string, start: number): number[] | undefined => {
  if ('name' in part && part.chars !== undefined) {
    const lengths = Array.from({ length: MAX_NUMBER_LENGTH }, (_, i) => i + 1);
    return lengths
      .map((length) => start + length)
      .filter((end) => end <= key.length && isNumberText(key.slice(start, end)));
  }
  const texts = 'text' in part ? [part.text] : part.oneOf;
  return texts
    ?.filter((text) => text !== '' && key.startsWith(text, start))
    .map((text) => start + text.length);
};

/**
 * Splits a key into its parts' texts, if there's exactly one way to: otherwise
 * `none` or `many`. It works back from the end, noting where each part could
 * start, so the time it takes doesn't depend on how many ways there are.
 */
const splitKey = (parts: readonly Part[], key: string): string[] | 'none' | 'many' => {
  const starts: Set<number>[] = [new Set([key.length])];
  for (const part of parts.toReversed()) {
    const next = starts[0]!;
    const last = Math.max(...next);
    const canStart = (start: number) =>
      endsOf(part, key, start)?.some((end) => next.has(end)) ?? start < last;
    starts.unshift(new Set(Array.from({ length: key.length }, (_, i) => i).filter(canStart)));
  }
  if (!starts[0]!.has(0)) return 'none';
  const texts: string[] = [];
  let start = 0;
  for (const [i, part] of parts.entries()) {
    const next = starts[i + 1]!;
    const later = [...next].filter((end) => end > start);
    const [end, another] = endsOf(part, key, start)?.filter((end) => next.has(end)) ?? later;
    if (another !== undefined) return 'many';
    texts.push(key.slice(start, end));
    start = end!;
  }
  return texts;
};

/** The value an attribute's text in a key stands for. */
const parseValue = (type: AttributeType | undefined, text: string): unknown => {
  if (type === 'number') return Number(text);
  if (type === 'boolean') return text === 'true';
  if (typeof type === 'object' && 'oneOf' in type) return type.oneOf.find((value) => String(value) === text);
  return text;
};

/** The attributes a key holds, or none if it doesn't fit its template in exactly one way. */
const readKey = (entity: EntityDefinition, template: string, key: string, known: Values): Values => {
  const parts = parseTemplate(template, entity.attributes);
  // Attributes already known can settle how to split the key, unless they disagree with it.
  const settled = parts.map((part) =>
    'name' in part && known[part.name] !== undefined ? { text: String(known[part.name]) } : part,
  );
  const split = splitKey(settled, key);
  const texts = split === 'none' ? splitKey(parts, key) : split;
  if (typeof texts === 'string') return {};
  const found = new Map<string, string>();
  for (const [i, part] of parts.entries()) {
    if (!('name' in part)) continue;
    // An attribute used twice has to have the same value both times.
    if ((found.get(part.name) ?? texts[i]) !== texts[i]) return {};
    found.set(part.name, texts[i]!);
  }
  return Object.fromEntries(
    [...found].map(([name, text]) => [name, parseValue(entity.attributes[name]?.type, text)]),
  );
};

/**
 * Fills in attributes that an older item has only in its `PK` and `SK`. Stored
 * attributes always win. An attribute stays unset if its key doesn't fit the
 * template, or fits it in more than one way. An item of another entity type,
 * which a query can return, is left as it is.
 *
 * The client's own reads and writes do this. Call it on items you get another
 * way, such as from a stream.
 */
export const recoverKeyAttributes = (entity: EntityDefinition, item: Values): Values => {
  if (placeholders(entity.key).every((name) => item[name] !== undefined)) return item;
  if (item.type !== undefined && item.type !== entity.type) return item;
  let row = item;
  // What one key gives can settle how to split the other, so the first is tried again.
  for (const name of ['PK', 'SK', 'PK'] as const) {
    const key = item[name];
    if (typeof key === 'string') row = { ...readKey(entity, entity.key[name], key, row), ...row };
  }
  return row;
};
