import { defineEntity, type Entities, type EntityConfig, type EntityDefinition } from '@bm8/aws-dynamodb';
import { compileEntity } from './compile.js';
import { overlaps } from './overlap.js';
import { parse, position, type SchemaError, type SchemaNode } from './parse.js';
import { validate } from './validate.js';

/** A problem `dynamo check` found: an error fails the check, a warning doesn't. */
export interface Finding extends SchemaError {
  severity: 'error' | 'warning';
}

export interface CheckResult {
  schema: SchemaNode;
  findings: Finding[];
  /** The definitions of the entities without errors, by name, as the file loads them. */
  definitions: Entities;
}

/** Checks a schema's syntax and rules, as the mapper does, without TypeScript. */
export const check = (source: string): CheckResult => {
  const schema = parse(source);
  const findings: Finding[] = schema.errors.map((error) => ({ ...error, severity: 'error' }));
  const definitions: Entities = {};
  // After a syntax error an entity can be missing its key, so its rules can't be checked.
  if (!schema.errors.some((error) => !error.recovered)) {
    const clean = [];
    for (const entity of schema.entities) {
      const problems = validate(entity);
      for (const problem of problems) {
        // An empty placeholder is a syntax error, and also not an attribute: report it once.
        const isSyntaxError = schema.errors.some(
          ({ start, length }) => problem.start >= start && problem.start < start + length,
        );
        if (!isSyntaxError) findings.push({ ...problem, severity: 'error' });
      }
      if (problems.length) continue;
      // What's left, such as managed and reserved names, only `defineEntity` checks.
      const { type, config } = compileEntity(entity);
      try {
        // Its types check a config written out in full, which this one isn't.
        definitions[entity.name.text] = (defineEntity as (type: string, config: EntityConfig) => EntityDefinition)(type, config);
      } catch (error) {
        const message = (error as Error).message.replace(/^defineEntity: /, '');
        findings.push({ message, start: entity.name.start, length: entity.name.text.length, severity: 'error' });
        continue;
      }
      clean.push(entity);
    }
    // Only between entities without errors: a broken one's keys and queries may not be what was meant.
    for (const overlap of overlaps(clean)) findings.push({ ...overlap, severity: 'warning' });
  }
  return { schema, findings: findings.sort((a, b) => a.start - b.start), definitions };
};

/** Findings as `file:line:column: severity: message`, one a line, in source order. */
export const formatFindings = (file: string, source: string, findings: Finding[]) =>
  findings.map((finding) => {
    const { line, column } = position(source, finding.start);
    return `${file}:${line}:${column}: ${finding.severity}: ${finding.message}`;
  });
