import dynamo from '@bm8/aws-dynamodb-schema/vite';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [dynamo()],
  test: {
    globalSetup: ['./test/global-setup.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
