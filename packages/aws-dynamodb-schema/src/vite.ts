import { loadDynamo } from './load.js';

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
      return { code: loadDynamo(file!), map: null };
    },
  };
}
