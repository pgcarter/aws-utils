import { attributeType, compileEntity } from './compile.js';
import type { EntityNode, SchemaNode, Token } from './parse.js';

/** `[virtualStart, virtualLength, originalStart, originalLength, kind]`, as TypeScript's content mapper protocol has it. */
export type Mapping = [number, number, number, number, number];

const VERBATIM = 0;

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

  doc = (lines: string[], indent = '') => {
    if (lines.length) this.write(`${indent}/** ${lines.join(`\n${indent} * `).replaceAll('*/', '*\\/')} */\n`);
  };
}

/**
 * The variable holding an entity's definition. Entity names can't contain `$`,
 * so it can't clash with an entity, or with the `$dynamo` namespace.
 */
const definitionVariable = (entity: EntityNode) => `${entity.name.text}$`;

const writeEntity = (out: Writer, entity: EntityNode) => {
  const { attributes: _, ...config } = compileEntity(entity).config;
  out.doc(entity.doc);
  out.write('export type ');
  out.copy(entity.name);
  out.write(` = typeof ${definitionVariable(entity)} extends $dynamo.EntityDefinition<string, infer Row> ? Row : never;\n`);
  out.write(`const ${definitionVariable(entity)} = $dynamo.defineEntity(${JSON.stringify(entity.type.text)}, {\n  attributes: {\n`);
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
  for (const [name, value] of Object.entries(config)) out.write(`  ${name}: ${JSON.stringify(value)},\n`);
  out.write('});\n\n');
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
