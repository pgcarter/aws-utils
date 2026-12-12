import { readFileSync } from 'node:fs';
import { defineConfig } from 'tsup';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  dts: { tsconfig: 'tsconfig.build.json' },
  tsconfig: 'tsconfig.build.json',
  clean: true,
  sourcemap: true,
  target: 'es2022',
  external: ['@aws-sdk/client-dynamodb', '@aws-sdk/lib-dynamodb', '@bm8/aws-core'],
  // Embeds this package's version so bundled consumers needn't ship package.json.
  define: { __LIBRARY_VERSION__: JSON.stringify(version) },
});
