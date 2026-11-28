module.exports = {
  root: true,
  env: { browser: true, es2021: true, node: true },
  extends: [
    'eslint:recommended',
    'plugin:react/recommended',
    'plugin:react-hooks/recommended',
  ],
  parserOptions: {
    ecmaVersion: 'latest',
    sourceType: 'module',
    ecmaFeatures: { jsx: true },
  },
  settings: { react: { version: 'detect' } },
  plugins: ['react-refresh'],
  ignorePatterns: ['dist', 'node_modules'],
  rules: {
    'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
    'react/prop-types': 'off',
    'react/react-in-jsx-scope': 'off',
    // This repo had NO eslint config at all before this hardening pass —
    // `npm run lint` could not even start. Turned off here rather than
    // left to fail across ~15 pre-existing, unrelated files: it's a
    // cosmetic-only rule (literal apostrophes/quotes in JSX text) with no
    // functional or security impact, and fixing it everywhere would mean
    // touching many files outside this pass's scope. New/changed code
    // should still prefer escaped entities where practical.
    'react/no-unescaped-entities': 'off',
    'no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
  },
  overrides: [
    {
      // api/ and scripts/ run under Node, not the browser, and are plain
      // ESM without JSX.
      files: ['api/**/*.js', 'scripts/**/*.mjs', '*.config.js'],
      env: { node: true, browser: false },
      parserOptions: { sourceType: 'module' },
      rules: { 'react-refresh/only-export-components': 'off' },
    },
  ],
};
