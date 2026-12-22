import type { Attributes, KeyTemplates, QueryConfig } from './definition.js';
import { PLACEHOLDER, placeholders } from './requests.js';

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
    .split(PLACEHOLDER)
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

/** Whether some text fits both patterns, or with `isPrefix` fits `condition` and begins some text fitting `key`. */
const canMatch = (condition: readonly Part[], key: readonly Part[], isPrefix: boolean): boolean =>
  reaches<[Pattern, Pattern]>([{ parts: condition }, { parts: key }], ([a, b], next) => {
    if (a.parts.length === 0 && (isPrefix || b.parts.length === 0)) return true;
    return steps(a).some(([charsA, restA]) =>
      steps(b).some(([charsB, restB]) => overlap(charsA, charsB) && next([restA, restB])),
    );
  });

/** What's left of a bound that the sort key equals so far, or `undefined` once it's certain to be inside it. */
type Bound = readonly number[] | undefined;

/** A bound as character codes, cut at its first placeholder, past which it's taken to be satisfied. */
const boundOf = (parts: readonly Part[]) => {
  const end = parts.findIndex((part) => !('text' in part));
  const text = parts.slice(0, end === -1 ? undefined : end).map((part) => ('text' in part ? part.text : ''));
  return { codes: [...text.join('')].map((char) => char.codePointAt(0)!), isOpen: end !== -1 };
};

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
      // Of any character at all, only the ends of the range and one just inside each can differ.
      const codes = chars ? [...chars].map((char) => char.codePointAt(0)!) : [min, min + 1, max - 1, max];
      return codes
        .filter((code) => code >= min && code <= max)
        .some((code) =>
          next([
            rest,
            low && code === low[0] ? low.slice(1) : undefined,
            t && code === t[0] ? t.slice(1) : undefined,
          ]),
        );
    });
  });
};

/**
 * Whether a query's condition could match a sort key built from the template.
 * Only `false` is certain: a placeholder in a bound is taken to have a value that suits.
 */
export const canMatchSortKey = (
  { begins, equals, between }: Pick<QueryConfig, 'begins' | 'equals' | 'between'>,
  { PK, SK }: KeyTemplates,
  attributes: Attributes,
): boolean => {
  const conditions = between ?? [begins ?? equals ?? ''];
  const templates = [SK, ...conditions].map((template) => parse(template, attributes));
  // An attribute in the partition's template has one value, so templates that start the same way with
  // those stay the same. Any other may differ: `{date}` in a condition is rarely the stored date.
  const fixed = placeholders({ PK, SK: '' });
  while (
    templates.every(([part]) => part && JSON.stringify(part) === JSON.stringify(templates[0]![0])) &&
    templates.every(([part]) => 'text' in part! || fixed.includes(part!.name))
  ) {
    for (const parts of templates) parts.shift();
  }
  const [key, first, second] = templates as [Part[], Part[], Part[]?];
  return second ? canBeBetween(key, first, second) : canMatch(first, key, equals === undefined);
};
