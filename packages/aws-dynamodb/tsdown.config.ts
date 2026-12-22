import { readFileSync } from 'node:fs';
import { defineConfig } from 'tsdown';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  dts: { sourcemap: false },
  clean: true,
  sourcemap: true,
  target: 'es2022',
  fixedExtension: false,
  deps: { neverBundle: ['@aws-sdk/client-dynamodb', '@aws-sdk/lib-dynamodb', '@bm8/aws-core'] },
  // Embeds this package's version so bundled consumers needn't ship package.json.
  define: { __LIBRARY_VERSION__: JSON.stringify(version) },
});
