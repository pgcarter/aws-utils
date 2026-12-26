import { defineConfig } from 'tsdown';
import { base } from '../../tsdown.base.mts';

export default defineConfig({ ...base, entry: ['src/vite.ts', 'src/esbuild.ts', 'src/register.ts', 'src/hooks.ts', 'src/mapper.ts', 'src/cli.ts'] });
