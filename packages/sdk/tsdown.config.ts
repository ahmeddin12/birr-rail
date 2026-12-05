import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  platform: 'node',
  target: 'node22',
  dts: true,
  clean: true,
  deps: {
    // Nothing from node_modules may end up in the JavaScript: the package has no dependencies.
    onlyBundle: [],
    // The API contract is plain types from a private workspace package: inline them into the
    // declarations, so users get the types without a package they cannot install.
    dts: { alwaysBundle: ['@birr-rail/shared'] },
  },
  // Checks of the package as published: its package.json, and its types in every way Node and
  // bundlers resolve them (ESM and CJS). Any problem fails the build.
  publint: { strict: true, level: 'suggestion' },
  attw: { profile: 'strict', level: 'error' },
});
