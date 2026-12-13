import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  target: 'node22',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  // The shared package is TypeScript source, so bundle it in. Everything listed
  // in this package's dependencies stays external and is installed in the image.
  noExternal: ['@chat/shared'],
});
