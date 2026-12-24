import { defineConfig } from 'tsdown';
import { base } from '../../tsdown.base.mts';

export default defineConfig({ ...base, entry: ['src/vite.ts', 'src/mapper.ts'] });
