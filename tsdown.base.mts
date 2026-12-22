import type { UserConfig } from 'tsdown';

/** Build settings every package shares. Each package's `dependencies` stay external by default. */
export const base = {
  entry: ['src/index.ts'],
  target: 'es2022',
  sourcemap: true,
  // Declaration maps would point at `src`, which isn't published.
  dts: { sourcemap: false },
  // Emit `.js` and `.d.ts`, the names each package.json's entry points use, not `.mjs`.
  fixedExtension: false,
} satisfies UserConfig;
