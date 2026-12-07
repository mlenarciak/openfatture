// ESLint for the API: one job, keeping storage access and tenant scopes in the repository layer (plan §5.1, PR-14).
// Type checking stays with `tsc`; formatting is not linted.
import tsParser from '@typescript-eslint/parser';
import noRawStorageKeys from './eslint-rules/no-raw-storage-keys.js';

/** Where keys may be written: the repository layer. packages/storage is the port itself and is not linted here. */
export const storageLayer = ['src/repo/**'];
/** The legacy `/api` store and its operator scripts (other key prefixes, an empty table); PR-57 deletes them. */
export const legacyStore = ['src/store.ts', 'src/membership.ts', 'src/provision.ts'];
/** The only module that turns a verified credential into a tenant scope (PR-25). */
export const scopeConstruction = ['src/v1/auth.ts'];
const files = ['src/**/*.{ts,mts,cts,tsx}', 'scripts/**/*.{ts,mts,cts,tsx}'];
const languageOptions = { parser: tsParser, parserOptions: { ecmaVersion: 'latest', sourceType: 'module' } };
const plugins = { openfatture: { rules: { 'no-raw-storage-keys': noRawStorageKeys } } };

export default [
  { ignores: ['dist/**', 'node_modules/**'] },
  { files, ignores: [...storageLayer, ...legacyStore], languageOptions, plugins, rules: { 'openfatture/no-raw-storage-keys': 'error' } },
  { files: scopeConstruction, languageOptions, plugins, rules: { 'openfatture/no-raw-storage-keys': ['error', { allowScopeConstruction: true }] } },
];
