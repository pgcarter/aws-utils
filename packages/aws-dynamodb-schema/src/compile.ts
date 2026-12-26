import type { AttributeDefinition, EntityConfig, QueryConfig } from '@bm8/aws-dynamodb';
import type { AttributeNode, EntityNode, KeyNode, QueryNode, SchemaNode } from './parse.js';

/** One entity of a schema, in the definition format `defineEntity` takes. */
export interface CompiledEntity {
  /** The entity's name on the client. */
  name: string;
  type: string;
  config: EntityConfig;
}

/** A string, number or boolean literal, as TypeScript writes it. */
const LITERAL = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|-?\d+(?:\.\d+)?|true|false/;
/** A union of literals, with TypeScript's optional leading `|`. */
const LITERAL_UNION = new RegExp(`^\\|?\\s*(?:${LITERAL.source})(?:\\s*\\|\\s*(?:${LITERAL.source}))*$`);

/** A single-quoted string rewritten in double quotes, so JSON can read it. */
const doubleQuoted = (literal: string) =>
  `"${literal.slice(1, -1).replace(/\\.|"/g, (found) => (found === "\\'" ? "'" : found === '"' ? '\\"' : found))}"`;

const literalValue = (literal: string): string | number | boolean =>
  JSON.parse(literal.startsWith("'") ? doubleQuoted(literal) : literal);

/**
 * Simple types and unions of literals are described exactly; any other
 * TypeScript type is opaque, keeping its text for the metadata.
 */
export const attributeType = (text: string): AttributeDefinition['type'] => {
  if (text === 'string' || text === 'number' || text === 'boolean') return text;
  if (LITERAL_UNION.test(text)) {
    return { oneOf: [...text.matchAll(new RegExp(LITERAL, 'g'))].map(([literal]) => literalValue(literal)) };
  }
  return { opaque: text };
};

const attribute = ({ type, optional }: AttributeNode): AttributeDefinition => ({
  type: attributeType(type.text),
  ...(optional ? { optional: true } : {}),
});

const templates = ({ PK, SK, sparse }: KeyNode) => ({
  PK: PK.text,
  SK: SK.text,
  ...(sparse ? { sparse: true } : {}),
});

const query = ({ index, condition }: QueryNode): QueryConfig => {
  const on = { index: index.text as QueryConfig['index'] };
  if (!condition) return on;
  if (condition.kind === 'between') return { ...on, between: [condition.from.text, condition.to.text] };
  return { ...on, [condition.kind]: condition.template.text } as QueryConfig;
};

export const compileEntity = ({ name, type, audit, doc, attributes, key, indexes, queries }: EntityNode): CompiledEntity => ({
  name: name.text,
  type: type.text,
  config: {
    ...(doc.length ? { description: doc.join('\n') } : {}),
    ...(audit ? {} : { audit: false }),
    attributes: Object.fromEntries(attributes.map((node) => [node.name.text, attribute(node)])),
    key: { PK: key!.PK.text, SK: key!.SK.text },
    ...(indexes.length ? { indexes: Object.fromEntries(indexes.map((node) => [node.index.text, templates(node)])) } : {}),
    ...(queries.length ? { queries: Object.fromEntries(queries.map((node) => [node.name.text, query(node)])) } : {}),
  },
});

export const compile = (schema: SchemaNode): CompiledEntity[] => schema.entities.map(compileEntity);

/** The module a `.dynamo` file loads as: its entities map, built with `defineEntity`. */
export const toModule = (schema: SchemaNode): string => {
  const entries = compile(schema).map(
    ({ name, type, config }) =>
      `  ${JSON.stringify(name)}: defineEntity(${JSON.stringify(type)}, ${JSON.stringify(config)}),\n`,
  );
  return `import { defineEntity } from '@bm8/aws-dynamodb';\n\nexport default {\n${entries.join('')}};\n`;
};
