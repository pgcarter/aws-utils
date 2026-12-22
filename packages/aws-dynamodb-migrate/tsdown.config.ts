import { defineConfig } from 'tsdown';
import { base } from '../../tsdown.base.mts';

export default defineConfig({ ...base, entry: ['src/index.ts', 'src/cli/bin.ts'] });
