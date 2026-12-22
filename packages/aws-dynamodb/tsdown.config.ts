import { readFileSync } from 'node:fs';
import { defineConfig } from 'tsdown';
import { base } from '../../tsdown.base.mts';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

export default defineConfig({
  ...base,
  // Embeds this package's version so bundled consumers needn't ship package.json.
  define: { __LIBRARY_VERSION__: JSON.stringify(version) },
});
