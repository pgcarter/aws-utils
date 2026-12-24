import { attributeType, compileEntity } from './compile.js';
import type { EntityNode, SchemaNode, Token } from './parse.js';
import { conditionTemplates, type Problem, validate } from './validate.js';

/** `[virtualStart, virtualLength, originalStart, originalLength, kind]`, as TypeScript's content mapper protocol has it. */
export type Mapping = [number, number, number, number, number];

const VERBATIM = 0;
const ATOM = 1;

/** TypeScript text, and where its pieces came from in the `.dynamo` file. */
class Writer {
  text = '';
  readonly mappings: Mapping[] = [];

  write = (text: string) => {
    this.text += text;
  };

  /** Writes a token as it is in the source, so TypeScript's errors about it land on it. */
  copy = (token: Token) => {
    this.mappings.push([this.text.length, token.text.length, token.start, token.text.length, VERBATIM]);
    this.text += token.text;
  };

  /** Writes text that stands for a span of the source, so TypeScript's errors about the text land on the span. */
  atom = (text: string, { start, length }: { start: number; length: number }) => {
    this.mappings.push([this.text.length, text.length, start, length, ATOM]);
    this.text += text;
  };

  doc = (lines: string[], indent = '') => {
    if (lines.length) this.write(`${indent}/** ${lines.join(`\n${indent} * `).replaceAll('*/', '*\\/')} */\n`);
  };
}

/**
 * The variable holding an entity's definition. Entity names can't contain `$`,
 * so it can't clash with an entity, or with the `$dynamo` namespace.
 */
const definitionVariable = (entity: EntityNode) => `${entity.name.text}$`;

/** Every placeholder in the entity's key, index and query templates. */
const placeholders = ({ key, indexes, queries }: EntityNode): Token[] =>
  [...[key!, ...indexes].flatMap(({ PK, SK }) => [PK, SK]), ...queries.flatMap(conditionTemplates)].flatMap(
    (template) => template.placeholders,
  );

/**
 * What TypeScript checks of an entity's templates, in source order. Each
 * placeholder is a read of the row's property, for TypeScript's suggestions,
 * completion and renames. Each broken rule is a call that can't be made, with
 * the rule's message as its argument; a placeholder it covers isn't read too,
 * as each place in the source can only be mapped once.
 */
const writeChecks = (out: Writer, entity: EntityNode, problems: Problem[]) => {
  // A placeholder that names no attribute is read like the others, so TypeScript reports it.
  const rules = problems.filter((problem) => !problem.unknownAttribute);
  const covered = (token: Token) =>
    rules.some(({ start, length }) => token.start >= start && token.start < start + length);
  const checks = [
    ...placeholders(entity)
      .filter((token) => !covered(token))
      .map((token) => ({
        start: token.start,
        write: () => {
          out.write(`({} as ${entity.name.text}).`);
          out.copy(token);
        },
      })),
    ...rules.map((rule) => ({
      start: rule.start,
      write: () => {
        out.write('$rule(');
        out.atom(JSON.stringify(rule.message), rule);
        out.write(')');
      },
    })),
  ];
  for (const { write } of checks.sort((a, b) => a.start - b.start)) {
    write();
    out.write(';\n');
  }
};

const writeEntity = (out: Writer, entity: EntityNode) => {
  const definition = definitionVariable(entity);
  const problems = validate(entity);
  const { attributes: _, indexes, queries, ...config } = compileEntity(entity).config;
  // `defineEntity` would report the problems too, but not at their place, so
  // they're left out: the key is emptied, and the indexes and queries dropped.
  const rest = problems.length ? { ...config, key: { PK: '', SK: '' } } : { ...config, indexes, queries };
  out.doc(entity.doc);
  // An interface, so TypeScript names it in errors rather than spelling out its attributes.
  out.write('export interface ');
  out.copy(entity.name);
  out.write(` extends ${definition}Row {}\n`);
  out.write(`type ${definition}Row = typeof ${definition} extends $dynamo.EntityDefinition<string, infer Row>`);
  out.write(' ? Row : never;\n');
  out.write(`const ${definition} = $dynamo.defineEntity(${JSON.stringify(entity.type.text)}, {\n  attributes: {\n`);
  for (const { name, optional, type, doc } of entity.attributes) {
    const runtime = attributeType(type.text);
    out.doc(doc, '    ');
    out.write('    ');
    out.copy(name);
    out.write(': { type: ');
    if (typeof runtime === 'object' && 'opaque' in runtime) {
      // The type as written, so TypeScript checks it, and its text for the metadata.
      out.write('$dynamo.opaque<');
      out.copy(type);
      out.write(`>(${JSON.stringify(type.text)})`);
    } else {
      out.write(JSON.stringify(runtime));
    }
    out.write(optional ? ', optional: true },\n' : ' },\n');
  }
  out.write('  },\n');
  for (const [name, value] of Object.entries(rest)) {
    if (value !== undefined) out.write(`  ${name}: ${JSON.stringify(value)},\n`);
  }
  out.write('});\n');
  writeChecks(out, entity, problems);
  out.write('\n');
};

/**
 * The TypeScript a `.dynamo` file stands for, for the type checker: the same
 * `defineEntity` calls the runtime module makes, so the client is typed as for
 * hand-written definitions, plus each entity's row type as a named export.
 */
export const toVirtual = (schema: SchemaNode): { text: string; mappings: Mapping[] } => {
  const out = new Writer();
  // A namespace, so attribute types can't use the library's names without importing them, and imports can't clash.
  out.write("import * as $dynamo from '@bm8/aws-dynamodb';\n");
  out.write('/** Takes nothing, so a call to it is an error: each shows a schema problem. */\n');
  out.write('declare function $rule(problem: never): void;\n');
  for (const line of schema.imports) {
    out.copy(line);
    out.write(';\n');
  }
  out.write('\n');
  if (schema.errors.length) {
    // The mapper reports the syntax errors; `any` stops them causing more where the file is used.
    for (const entity of schema.entities) out.write(`export type ${entity.name.text} = any;\n`);
    out.write('declare const entities: any;\nexport default entities;\n');
    return out;
  }
  for (const entity of schema.entities) writeEntity(out, entity);
  out.write('export default {\n');
  for (const entity of schema.entities) out.write(`  ${entity.name.text}: ${definitionVariable(entity)},\n`);
  out.write('};\n');
  return out;
};
