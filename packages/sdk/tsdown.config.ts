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
});
