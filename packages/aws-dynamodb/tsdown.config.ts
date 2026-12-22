import { readFileSync } from 'node:fs';
import { defineConfig } from 'tsdown';
import { base } from '../../tsdown.base.mts';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

export default defineConfig({
  ...base,
  // `next` is the replacement client, on a temporary entry point until it takes over the main one.
  entry: ['src/index.ts', 'src/next/index.ts'],
  // Embeds this package's version so bundled consumers needn't ship package.json.
  define: { __LIBRARY_VERSION__: JSON.stringify(version) },
});
