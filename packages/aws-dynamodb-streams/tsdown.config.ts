import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  dts: { sourcemap: false },
  clean: true,
  sourcemap: true,
  target: 'es2022',
  fixedExtension: false,
  deps: {
    neverBundle: [
      '@aws-sdk/client-dynamodb-streams',
      '@aws-sdk/util-dynamodb',
      '@bm8/aws-dynamodb',
    ],
  },
});
