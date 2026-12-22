import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  dts: { sourcemap: false },
  clean: true,
  sourcemap: true,
  target: 'es2022',
  fixedExtension: false,
  deps: { neverBundle: ['@aws-sdk/client-s3', '@aws-sdk/s3-request-presigner', '@bm8/aws-core'] },
});
