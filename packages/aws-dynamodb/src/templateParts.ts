import type { Attributes } from './definition.js';
import { PLACEHOLDER } from './requests.js';

/** Every character `String(number)` can use. */
const NUMBER_CHARS = '0123456789.-+e';

/** A piece of a template: literal text, or an attribute's value. */
export type Part =
  | { text: string }
  /** `oneOf` lists the possible values. Otherwise it's any text, made only of `chars` if it's a number. */
  | { name: string; oneOf?: readonly string[]; chars?: string };

const placeholder = (name: string, attributes: Attributes): Part => {
  const type = Object.hasOwn(attributes, name) ? attributes[name]!.type : undefined;
  if (type === 'number') return { name, chars: NUMBER_CHARS };
  if (type === 'boolean') return { name, oneOf: ['true', 'false'] };
  if (typeof type === 'object' && 'oneOf' in type) return { name, oneOf: type.oneOf.map(String) };
  return { name };
};

/** Splits a template into its parts, leaving out empty text. */
export const parseTemplate = (template: string, attributes: Attributes): Part[] =>
  template
    .split(PLACEHOLDER)
    .map((piece, i) => (i % 2 === 0 ? { text: piece } : placeholder(piece, attributes)))
    .filter((part) => !('text' in part && part.text === ''));
