import { readFileSync } from 'node:fs';
import { toModule } from './compile.js';
import { formatErrors, parse } from './parse.js';

/**
 * A `.dynamo` file as JavaScript: a module whose default export maps each
 * entity's name to its definition. Every loader serves this, so they all
 * give the same module. Throws an error listing the file's syntax errors.
 */
export const loadDynamo = (file: string): string => {
  const source = readFileSync(file, 'utf8');
  const schema = parse(source);
  if (schema.errors.length) throw new Error(formatErrors(file, source, schema.errors));
  return toModule(schema);
};
