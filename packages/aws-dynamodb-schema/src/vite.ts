import { readFileSync } from 'node:fs';
import { toModule } from './compile.js';
import { formatErrors, parse } from './parse.js';

/** The parts of a Vite plugin this one uses, so the package needn't depend on Vite. */
export interface DynamoVitePlugin {
  name: string;
  enforce: 'pre';
  load(id: string): { code: string; map: null } | null;
}

/** Loads `.dynamo` files in Vite and Vitest, as their entities map. */
export default function dynamo(): DynamoVitePlugin {
  return {
    name: 'dynamo',
    enforce: 'pre',
    load(id) {
      // Vite may add a query, like `?import`, to the file's path.
      const [file] = id.split('?');
      if (!file!.endsWith('.dynamo')) return null;
      const source = readFileSync(file!, 'utf8');
      const schema = parse(source);
      if (schema.errors.length) throw new Error(formatErrors(file!, source, schema.errors));
      return { code: toModule(schema), map: null };
    },
  };
}
