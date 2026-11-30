// ESLint for the web app: one job, keeping user-visible text in the i18n catalogues (plan §8.2 PR-16).
// Type checking stays with `tsc`; formatting is not linted.
import tsParser from '@typescript-eslint/parser';
import noLiteralUiText from './eslint-rules/no-literal-ui-text.js';

export const uiTextOptions = {
  // Attributes and component props whose value is shown or read out to the user.
  attributes: ['aria-label', 'aria-description', 'aria-placeholder', 'aria-roledescription', 'aria-valuetext', 'alt', 'title', 'placeholder', 'label', 'subtitle', 'description', 'eyebrow', 'detail', 'heading', 'message', 'status', 'text', 'caption', 'hint', 'tooltip'],
  // Shown by inputs, except on the elements whose value is a code (and on hidden, checkbox and radio inputs).
  valueAttributes: ['value', 'defaultValue'],
  valueExempt: ['option', 'select', 'button', 'NativeSelect', 'NativeSelectOption', 'ToggleGroup', 'ToggleGroupItem', 'Button'],
  // Calls whose first argument is shown to the user (for `.promise`, the messages of the second argument).
  callees: ['notify', 'alert', 'confirm', 'setError', ...['toast', 'notifyToast'].flatMap(name => [name, `${name}.success`, `${name}.error`, `${name}.info`, `${name}.warning`, `${name}.loading`, `${name}.message`, `${name}.promise`])],
  // Errors whose message reaches the screen (sentences only: codes such as 'NOT_FOUND' pass).
  errorConstructors: ['Error', 'TypeError', 'RangeError', 'ApiError', 'DemoError'],
  // Names that are the same in every language: the brand and the SdI web-service names.
  allow: ['openfatture', 'RicezioneFatture', 'TrasmissioneFatture'],
};

export default [
  { ignores: ['dist/**', 'node_modules/**'] },
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: { parser: tsParser, parserOptions: { ecmaVersion: 'latest', sourceType: 'module', ecmaFeatures: { jsx: true } } },
    plugins: { openfatture: { rules: { 'no-literal-ui-text': noLiteralUiText } } },
    rules: { 'openfatture/no-literal-ui-text': ['error', uiTextOptions] },
  },
];
