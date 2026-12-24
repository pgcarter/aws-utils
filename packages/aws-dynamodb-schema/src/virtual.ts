import { attributeType, compileEntity } from './compile.js';
import { conditionTemplates, type EntityNode, type SchemaNode, type Token } from './parse.js';
import { type Problem, validate } from './validate.js';

/** `[virtualStart, virtualLength, originalStart, originalLength, kind]`, as TypeScript's content mapper protocol has it. */
export type Mapping = [number, number, number, number, number];

/** `[originalStart, originalLength, virtualStart, virtualEnd, policy]`: TypeScript's errors in the virtual range are dropped. */
export type IgnoreDirective = [number, number, number, number, typeof IGNORE];

const IGNORE = 0;

const VERBATIM = 0;
const ATOM = 1;

/** TypeScript text, and where its pieces came from in the `.dynamo` file. */
class Writer {
  text = '';
  readonly mappings: Mapping[] = [];
  readonly ignored: IgnoreDirective[] = [];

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

  /** Writes TypeScript whose errors aren't shown, as the schema's own error already covers them. */
  ignoring = ({ start, length }: { start: number; length: number }, write: () => void) => {
    const virtualStart = this.text.length;
    write();
    this.ignored.push([start, length, virtualStart, this.text.length, IGNORE]);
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

/** Every attribute name in the entity's templates and query parameters. */
const attributeReads = ({ key, indexes, queries }: EntityNode): Token[] => [
  ...[key!, ...indexes].flatMap(({ PK, SK }) => [PK, SK]).flatMap((template) => template.placeholders),
  ...queries.flatMap((query) => [...query.params, ...conditionTemplates(query).flatMap((t) => t.placeholders)]),
];

/**
 * What TypeScript checks of an entity's templates, in source order. Each
 * placeholder is a read of the row's property, for TypeScript's suggestions,
 * completion and renames. Each broken rule is a call that can't be made, with
 * the rule's message as its argument; a placeholder it covers isn't read too,
 * as the protocol has each place in the source mapped once.
 */
const writeChecks = (out: Writer, entity: EntityNode, problems: Problem[]) => {
  // A placeholder that names no attribute is read like the others, so TypeScript reports it.
  const rules = problems.filter((problem) => !problem.unknownAttribute);
  const covered = (token: Token) =>
    rules.some(({ start, length }) => token.start >= start && token.start < start + length);
  const checks = [
    ...attributeReads(entity)
      .filter((token) => !covered(token))
      .map((token) => ({
        start: token.start,
        write: () => {
          if (token.text !== '') {
            out.write(`({} as ${entity.name.text}).`);
            out.copy(token);
            out.write(';');
            return;
          }
          // An empty placeholder is a read by an empty string, for completion
          // inside `{}`. TypeScript's error about it would repeat the parser's.
          out.ignoring({ start: token.start - 1, length: 2 }, () => {
            out.write(`({} as ${entity.name.text})["`);
            out.copy(token);
            out.write('"];');
          });
        },
      })),
    ...rules.map((rule) => ({
      start: rule.start,
      write: () => {
        out.write('$rule(');
        out.atom(JSON.stringify(rule.message), rule);
        out.write(');');
      },
    })),
  ];
  for (const { write } of checks.sort((a, b) => a.start - b.start)) {
    write();
    out.write('\n');
  }
};

/**
 * The entity's row type, as an interface declaring each attribute with its
 * comment, and typed as `defineEntity` types it. The entity's client uses it
 * (see `$Entity`), so every use of an attribute leads back to its line in the
 * schema: for hover, go-to-definition and renames. An interface, too, so
 * TypeScript names it in errors rather than spelling out its attributes.
 */
const writeRow = (out: Writer, entity: EntityNode) => {
  const inferred = `${definitionVariable(entity)}Inferred`;
  out.doc(entity.doc);
  out.write('export interface ');
  out.copy(entity.name);
  out.write(' {\n');
  for (const { name, optional, doc } of entity.attributes) {
    out.doc(doc, '  ');
    out.write('  ');
    out.copy(name);
    const type = `${inferred}[${JSON.stringify(name.text)}]`;
    out.write(optional ? `?: Exclude<${type}, undefined>;\n` : `: ${type};\n`);
  }
  out.write('}\n');
  out.write(
    `type ${inferred} = typeof ${definitionVariable(entity)}Config extends $dynamo.EntityDefinition<string, infer Row>`,
  );
  out.write(' ? Row : never;\n');
};

/** The entity's queries, by names copied from the schema, so calls to them lead back to it. */
const writeQueries = (out: Writer, entity: EntityNode, queries: Record<string, unknown>) => {
  out.write('  queries: {\n');
  for (const { name, doc } of entity.queries) {
    out.doc(doc, '    ');
    out.write('    ');
    out.copy(name);
    out.write(`: ${JSON.stringify(queries[name.text])},\n`);
  }
  out.write('  },\n');
};

const writeEntity = (out: Writer, entity: EntityNode) => {
  const definition = definitionVariable(entity);
  const problems = validate(entity);
  const { attributes: _, indexes, queries, ...config } = compileEntity(entity).config;
  // `defineEntity` would report the problems too, but not at their place, so
  // they're left out: the key is emptied, and the indexes and queries dropped.
  const rest = problems.length ? { ...config, key: { PK: '', SK: '' } } : { ...config, indexes };
  writeRow(out, entity);
  out.write(
    `const ${definition}Config = $dynamo.defineEntity(${JSON.stringify(entity.type.text)}, {\n  attributes: {\n`,
  );
  for (const { name, optional, type } of entity.attributes) {
    const runtime = attributeType(type.text);
    out.write(`    ${name.text}: { type: `);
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
  if (!problems.length && queries) writeQueries(out, entity, queries);
  out.write('});\n');
  out.write(
    `const ${definition}: $Entity<typeof ${definition}Config, ${entity.name.text}> = ${definition}Config as never;\n`,
  );
  writeChecks(out, entity, problems);
  out.write('\n');
};

/**
 * The TypeScript a `.dynamo` file stands for, for the type checker: the same
 * `defineEntity` calls the runtime module makes, so the client is typed as for
 * hand-written definitions, plus each entity's row type as a named export. The
 * client's rows, keys and query parameters use that row type, and its query
 * names are copied from the schema, so editors lead from each use back to it.
 */
export const toVirtual = (
  schema: SchemaNode,
): {
  text: string;
  mappings: Mapping[];
  diagnosticDirectives: { unusedExpectDirectiveDiagnostics: []; directives: IgnoreDirective[] };
} => {
  const out = new Writer();
  // A namespace, so attribute types can't use the library's names without importing them, and imports can't clash.
  out.write("import * as $dynamo from '@bm8/aws-dynamodb';\n");
  out.write('/** Takes nothing, so a call to it is an error: each shows a schema problem. */\n');
  out.write('declare function $rule(problem: never): void;\n');
  out.write('/** The definition `D`, with `Row` as its row type, in its rows, keys and query parameters. */\n');
  out.write('type $Entity<D, Row extends object> =\n');
  out.write(
    '  D extends $dynamo.EntityDefinition<infer T, object, infer Key, infer Audit, infer Counter, infer Queries>\n',
  );
  out.write('    ? $dynamo.EntityDefinition<T, Row, Key, Audit, Counter, {\n');
  out.write('        [Name in keyof Queries]: Queries[Name] extends $dynamo.NamedQuery<infer Params, infer IsOnKey>\n');
  out.write('          ? $dynamo.NamedQuery<Required<Pick<Row, keyof Params & keyof Row>>, IsOnKey>\n');
  out.write('          : never;\n');
  out.write('      }>\n');
  out.write('    : never;\n');
  for (const line of schema.imports) {
    out.copy(line);
    out.write(';\n');
  }
  out.write('\n');
  const result = () => ({
    text: out.text,
    mappings: out.mappings,
    diagnosticDirectives: { unusedExpectDirectiveDiagnostics: [] as [], directives: out.ignored },
  });
  if (schema.errors.some((error) => !error.recovered)) {
    // The mapper reports the syntax errors; `any` stops them causing more where the file is used.
    for (const entity of schema.entities) out.write(`export type ${entity.name.text} = any;\n`);
    out.write('declare const entities: any;\nexport default entities;\n');
    return result();
  }
  for (const entity of schema.entities) writeEntity(out, entity);
  out.write('export default {\n');
  for (const entity of schema.entities) {
    // The entity name a second time, so a rename in the schema reaches the client
    // too. The protocol asks for each place in the source to be mapped once, but
    // TypeScript 7.1 follows both; the editor tests check that it still does.
    out.write('  ');
    out.copy(entity.name);
    out.write(`: ${definitionVariable(entity)},\n`);
  }
  out.write('};\n');
  return result();
};
