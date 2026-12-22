import type { Attributes, QueryConfig } from './definition.js';

/** A piece of a template: literal text, or an attribute's value. */
type Part =
  | { text: string }
  /** `oneOf` lists the possible values. Otherwise it's any text made of `chars`, or of anything. */
  | { name: string; oneOf?: readonly string[]; chars?: string };

const NUMBER_CHARS = '0123456789.-+e';

const placeholder = (name: string, attributes: Attributes): Part => {
  const type = Object.hasOwn(attributes, name) ? attributes[name]!.type : undefined;
  if (type === 'number') return { name, chars: NUMBER_CHARS };
  if (type === 'boolean') return { name, oneOf: ['true', 'false'] };
  if (typeof type === 'object' && 'oneOf' in type) return { name, oneOf: type.oneOf.map(String) };
  return { name };
};

const parse = (template: string, attributes: Attributes): Part[] =>
  template
    .split(/\{([^}]*)\}/)
    .map((piece, i) => (i % 2 === 0 ? { text: piece } : placeholder(piece, attributes)))
    .filter((part) => !('text' in part && part.text === ''));

/** A character an unfinished pattern can continue with (`undefined` is any), and what's then left. */
type Step = readonly [chars: string | undefined, rest: Pattern];

/** Parts still to match. `inside` is a placeholder that has a character already, so it may end or go on. */
interface Pattern {
  inside?: { chars?: string };
  parts: readonly Part[];
}

const steps = ({ inside, parts }: Pattern): Step[] => {
  const stay: Step[] = inside ? [[inside.chars, { inside, parts }]] : [];
  const [part, ...rest] = parts;
  if (!part) return stay;
  if (!('text' in part) && !part.oneOf) {
    return [...stay, [part.chars, { inside: { chars: part.chars }, parts: rest }]];
  }
  const texts = 'text' in part ? [part.text] : part.oneOf!;
  return [
    ...stay,
    ...texts.flatMap((text): Step[] => {
      const [char, ...others] = text;
      if (char === undefined) return [];
      const remaining = others.join('');
      return [[char, { parts: remaining === '' ? rest : [{ text: remaining }, ...rest] }]];
    }),
  ];
};

const overlap = (a: string | undefined, b: string | undefined) =>
  a === undefined || b === undefined || [...a].some((char) => b.includes(char));

/** Whether some text fits both patterns, or with `isPrefix` fits `condition` and begins some text fitting `key`. */
const canMatch = (condition: readonly Part[], key: readonly Part[], isPrefix: boolean): boolean => {
  const seen = new Set<string>();
  const search = (a: Pattern, b: Pattern): boolean => {
    const state = JSON.stringify([a, b]);
    if (seen.has(state)) return false;
    seen.add(state);
    if (a.parts.length === 0 && (isPrefix || b.parts.length === 0)) return true;
    return steps(a).some(([charsA, restA]) =>
      steps(b).some(([charsB, restB]) => overlap(charsA, charsB) && search(restA, restB)),
    );
  };
  // An attribute has one value, so where both start the same way they stay the same.
  let shared = 0;
  while (
    shared < Math.min(condition.length, key.length) &&
    JSON.stringify(condition[shared]) === JSON.stringify(key[shared])
  ) {
    shared += 1;
  }
  return search({ parts: condition.slice(shared) }, { parts: key.slice(shared) });
};

/** A single character, or a placeholder whose value could be anything. */
type Token = string | { name: string };

const tokens = (parts: readonly Part[]): Token[] =>
  parts.flatMap((part): Token[] => ('text' in part ? [...part.text] : [{ name: part.name }]));

/** Every way to fill in the placeholders that have a fixed list of values. */
const expand = (parts: readonly Part[]): Part[][] =>
  parts.reduce<Part[][]>(
    (keys, part) =>
      'oneOf' in part && part.oneOf
        ? keys.flatMap((key) => part.oneOf!.map((text) => [...key, { text }]))
        : keys.map((key) => [...key, part]),
    [[]],
  );

/** Orders two templates as DynamoDB orders their values, or `undefined` if that depends on the values. */
const order = (a: readonly Token[], b: readonly Token[]): number | undefined => {
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    const [x, y] = [a[i]!, b[i]!];
    if (typeof x === 'string' && typeof y === 'string') {
      if (x !== y) return x.codePointAt(0)! - y.codePointAt(0)!;
    } else if (typeof x === 'string' || typeof y === 'string' || x.name !== y.name) {
      return undefined;
    }
  }
  return a.length - b.length;
};

/** Whether a query's condition could match any sort key built from the template. */
export const canMatchSortKey = (
  { begins, equals, between }: Pick<QueryConfig, 'begins' | 'equals' | 'between'>,
  sortKey: string,
  attributes: Attributes,
): boolean => {
  const key = parse(sortKey, attributes);
  if (between) {
    const [from, to] = between.map((bound) => tokens(parse(bound, attributes))) as [Token[], Token[]];
    if ((order(from, to) ?? 0) > 0) return false;
    return expand(key)
      .map(tokens)
      .some((text) => (order(from, text) ?? 0) <= 0 && (order(text, to) ?? 0) <= 0);
  }
  const condition = begins ?? equals;
  return condition === undefined || canMatch(parse(condition, attributes), key, begins !== undefined);
};
