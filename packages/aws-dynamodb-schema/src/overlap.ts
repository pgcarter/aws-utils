import { attributeType } from './compile.js';
import type { EntityNode, KeyNode, QueryNode, SchemaError, TemplateNode } from './parse.js';

/**
 * Characters a step can take: `only` these, or any `not` in `not`. The
 * alphabet is taken to be endless, so there is always a character `not` allows.
 */
type Chars = { only: string } | { not: string };

/** A piece of a template: literal text, one of some values, or a placeholder's characters, at least one. */
type Part = { text: string } | { oneOf: readonly string[] } | { chars: Chars };

/** Parts still to match. `inside` is a placeholder that has a character already, so it may end or go on. */
interface Pattern {
  inside?: Chars;
  parts: readonly Part[];
}

type Step = readonly [chars: Chars, rest: Pattern];

/** Every character `String(number)` can use, `NaN` and `Infinity` included. */
const NUMBER_CHARS = '0123456789.-+eNaIfity';
/** The overlap check takes it that a placeholder's value has no `#`, so `#` keeps a key's parts apart. */
const VALUE: Chars = { not: '#' };

const toParts = ({ text, start: templateStart, placeholders }: TemplateNode, entity: EntityNode): Part[] => {
  const types = new Map(entity.attributes.map(({ name, type }) => [name.text, attributeType(type.text)]));
  const parts: Part[] = [];
  let from = 0;
  for (const { text: name, start } of placeholders) {
    // Offsets are in the file; the `{` is just before the name.
    const open = start - templateStart - 1;
    if (open - from > 0) parts.push({ text: text.slice(from, open) });
    const type = types.get(name);
    parts.push(
      type === 'number'
        ? { chars: { only: NUMBER_CHARS } }
        : type === 'boolean'
          ? { oneOf: ['true', 'false'] }
          : typeof type === 'object' && 'oneOf' in type
            ? { oneOf: type.oneOf.map(String) }
            : { chars: VALUE },
    );
    from = open + name.length + 2;
  }
  if (from < text.length) parts.push({ text: text.slice(from) });
  return parts;
};

const steps = ({ inside, parts }: Pattern): Step[] => {
  const stay: Step[] = inside ? [[inside, { inside, parts }]] : [];
  const [part, ...rest] = parts;
  if (!part) return stay;
  if ('chars' in part) return [...stay, [part.chars, { inside: part.chars, parts: rest }]];
  const texts = 'text' in part ? [part.text] : part.oneOf;
  return [
    ...stay,
    ...texts.flatMap((text): Step[] => {
      const [char, ...others] = text;
      // An empty value of a union: as if the part weren't there.
      if (char === undefined) return steps({ parts: rest });
      const remaining = others.join('');
      return [[{ only: char }, { parts: remaining === '' ? rest : [{ text: remaining }, ...rest] }]];
    }),
  ];
};

const allows = (chars: Chars, char: string) => ('only' in chars ? chars.only.includes(char) : !chars.not.includes(char));

/** Whether some character is in both. */
const share = (a: Chars, b: Chars): boolean =>
  'only' in a ? [...a.only].some((char) => allows(b, char)) : 'only' in b ? share(b, a) : true;

/** Runs `search` over a graph of states, giving up on any it has already tried. */
const reaches = <State>(start: State, search: (state: State, next: (state: State) => boolean) => boolean) => {
  const seen = new Set<string>();
  const next = (state: State): boolean => {
    const id = JSON.stringify(state);
    if (seen.has(id)) return false;
    seen.add(id);
    return search(state, next);
  };
  return next(start);
};

/** Whether some text fits both, or with `isPrefix` fits `a` and begins some text fitting `b`. */
const canMatch = (a: readonly Part[], b: readonly Part[], isPrefix: boolean): boolean =>
  reaches<[Pattern, Pattern]>([{ parts: a }, { parts: b }], ([x, y], next) => {
    if (x.parts.length === 0 && (isPrefix || y.parts.length === 0)) return true;
    return steps(x).some(([charsX, restX]) => steps(y).some(([charsY, restY]) => share(charsX, charsY) && next([restX, restY])));
  });

/** A bound as character codes, cut at its first part that isn't text, past which it's taken to be satisfied. */
const boundOf = (parts: readonly Part[]) => {
  const end = parts.findIndex((part) => !('text' in part));
  const text = parts.slice(0, end === -1 ? undefined : end).map((part) => ('text' in part ? part.text : ''));
  return { codes: [...text.join('')].map((char) => char.codePointAt(0)!), isOpen: end !== -1 };
};

/** What's left of a bound that the text equals so far, or `undefined` once it's certain to be inside it. */
type Bound = readonly number[] | undefined;

/** Whether some text fitting `key` could sort from `from` to `to`, inclusive. */
const canBeBetween = (key: readonly Part[], from: readonly Part[], to: readonly Part[]): boolean => {
  const [lower, upper] = [boundOf(from), boundOf(to)];
  return reaches<[Pattern, Bound, Bound]>([{ parts: key }, lower.codes, upper.codes], ([pattern, f, t], next) => {
    const low = f?.length === 0 ? undefined : f;
    if (t?.length === 0 && upper.isOpen) return next([pattern, low, undefined]);
    if (low === undefined && t === undefined) return true;
    if (pattern.parts.length === 0 && low === undefined) return true;
    // Longer than `to`, having equalled all of it.
    if (t?.length === 0) return false;
    const [min, max] = [low?.[0] ?? 0, t?.[0] ?? 0x10ffff];
    return steps(pattern).some(([chars, rest]) => {
      // Of any other character, only the ends of the range and those just inside them can differ.
      const codes =
        'only' in chars
          ? [...chars.only].map((char) => char.codePointAt(0)!)
          : [min, min + 1, min + 2, max - 2, max - 1, max].filter((code) => allows(chars, String.fromCodePoint(code)));
      return codes
        .filter((code) => code >= min && code <= max)
        .some((code) =>
          next([rest, low && code === low[0] ? low.slice(1) : undefined, t && code === t[0] ? t.slice(1) : undefined]),
        );
    });
  });
};

const keyNode = (entity: EntityNode, index: string): KeyNode | undefined =>
  index === 'key' ? entity.key : entity.indexes.find((node) => node.index.text === index);

/** Whether a query of `entity` can find items of `other`, whose index it uses is `theirs`. */
const canReturn = (query: QueryNode, entity: EntityNode, other: EntityNode, theirs: KeyNode) => {
  const ours = keyNode(entity, query.index.text)!;
  if (!canMatch(toParts(ours.PK, entity), toParts(theirs.PK, other), false)) return false;
  const { condition } = query;
  const sortKey = toParts(theirs.SK, other);
  if (!condition) return true;
  if (condition.kind === 'between') {
    return canBeBetween(sortKey, toParts(condition.from, entity), toParts(condition.to, entity));
  }
  return canMatch(toParts(condition.template, entity), sortKey, condition.kind === 'begins');
};

const list = (names: string[]) =>
  names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

const at = ({ text, start }: { text: string; start: number }, message: string): SchemaError => ({
  message,
  start,
  length: text.length,
});

/**
 * Where entities can share items: keys that can be equal, so one entity's
 * item can overwrite another's, and queries that can return another entity's
 * items. Takes a placeholder's value to be non-empty and to have no `#`.
 * The entities must have keys, and queries only on their own indexes.
 */
export const overlaps = (entities: EntityNode[]): SchemaError[] => {
  const found: SchemaError[] = [];
  for (const [i, entity] of entities.entries()) {
    const key = entity.key!;
    const earlier = entities
      .slice(0, i)
      .filter(
        (other) =>
          canMatch(toParts(key.PK, entity), toParts(other.key!.PK, other), false) &&
          canMatch(toParts(key.SK, entity), toParts(other.key!.SK, other), false),
      )
      .map(({ name }) => `${name.text}'s`);
    if (earlier.length) {
      found.push(
        at(key.index, `${entity.name.text}'s key can be the same as ${list(earlier)}, so either can overwrite the other`),
      );
    }
    for (const query of entity.queries) {
      const others = entities.filter((other) => {
        const theirs = keyNode(other, query.index.text);
        return other !== entity && theirs && canReturn(query, entity, other, theirs);
      });
      if (others.length) {
        found.push(at(query.name, `${query.name.text} can return ${list(others.map(({ name }) => name.text))} items too`));
      }
    }
  }
  return found;
};
