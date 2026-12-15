/** The API emits these absolute problem types. Serve their exact paths with both languages on the same page. */
import { fill, PROBLEM_CATALOG, PROBLEM_TYPE_BASE } from '../../api/src/v1/errors/catalog';
import { version } from './api-contract';

export const problems = Object.entries(PROBLEM_CATALOG).map(([code, value]) => ({
  ...value, code,
  path: new URL(code, PROBLEM_TYPE_BASE).pathname,
  detail: { it: fill(value.detail.it, { supported: version }), en: fill(value.detail.en, { supported: version }) },
})).sort((a, b) => a.status - b.status || a.code.localeCompare(b.code));
export type Problem = (typeof problems)[number];
