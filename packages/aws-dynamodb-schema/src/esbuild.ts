import { dirname } from 'node:path';
import { loadDynamo } from './load.js';

/** The parts of an esbuild plugin this one uses, so the package needn't depend on esbuild. */
export interface DynamoEsbuildPlugin {
  name: string;
  setup(build: {
    onLoad(
      options: { filter: RegExp },
      callback: (args: { path: string }) => { contents: string; loader: 'js'; resolveDir: string },
    ): void;
  }): void;
}

/** Loads `.dynamo` files in esbuild bundles, as their entities map. */
export default function dynamo(): DynamoEsbuildPlugin {
  return {
    name: 'dynamo',
    setup(build) {
      build.onLoad({ filter: /\.dynamo$/ }, ({ path }) => ({
        contents: loadDynamo(path),
        loader: 'js',
        // The module imports `@bm8/aws-dynamodb`, found from beside the schema.
        resolveDir: dirname(path),
      }));
    },
  };
}
