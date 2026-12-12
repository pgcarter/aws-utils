/**
 * A key template: literal text with `{name}` placeholders (`{name:number}` for
 * a numeric part), or an array of such templates for a union key.
 */
export type KeyTemplate = string | readonly string[];

type PlaceholderType<P extends string> = P extends `${string}:number` ? number : string;

type ParseTemplate<S extends string> = S extends `${infer Pre}{${infer P}}${infer Rest}`
  ? `${Pre}${PlaceholderType<P>}${ParseTemplate<Rest>}`
  : S;

/** The key value type a template (or array of templates) describes. */
export type TemplateKey<T extends KeyTemplate> = T extends readonly string[]
  ? ParseTemplate<T[number]>
  : T extends string
    ? ParseTemplate<T>
    : never;

type PlaceholderName<P extends string> = P extends `${infer N}:number` ? N : P;

type TemplatePlaceholders<S extends string> = S extends `${string}{${infer P}}${infer Rest}`
  ? PlaceholderName<P> | TemplatePlaceholders<Rest>
  : never;

/** Placeholders in a template that name no attribute and aren't `_` labels. */
type UnknownPlaceholders<T extends KeyTemplate, TAttrs> = Exclude<
  TemplatePlaceholders<T extends readonly string[] ? T[number] : T & string>,
  (keyof TAttrs & string) | `_${string}`
>;

export type CheckTemplates<T, TAttrs> = {
  [K in keyof T as T[K] extends KeyTemplate
    ? [UnknownPlaceholders<T[K], TAttrs>] extends [never]
      ? never
      : K
    : never]: T[K] extends KeyTemplate
    ? { unknownPlaceholder: UnknownPlaceholders<T[K], TAttrs> }
    : never;
};
