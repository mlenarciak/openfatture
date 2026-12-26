import type { Plugin } from 'vite';
import type { Messages } from './src/i18n/index';

// The two original JSON files stay authoritative. Add a section here only if a signed-out route uses it.
const entry = new Set<string>([
  'auth', 'brand', 'common', 'demo', 'errors', 'legal', 'locale', 'meta', 'public', 'signup', 'theme',
] satisfies (keyof Messages)[]);

/** Select before Vite compiles JSON, so the public and workspace chunks contain disjoint strings.
 * Leave ordinary imports alone for type, translation, glossary and documentation tests.
 */
export function catalogues(): Plugin {
  return {
    name: 'openfatture-catalogues',
    enforce: 'pre',
    transform(code, id) {
      const match = /\/src\/i18n\/(?:it|en)\.json\?of-(entry|workspace)(?:&|$)/.exec(id.replaceAll('\\', '/'));
      if (!match) return;
      const source = JSON.parse(code) as Record<string, unknown>;
      if (Object.keys(source).length === 0 || !source['public'] || !source['invoices']) throw new Error('Expected a complete message catalogue');
      const selected = Object.entries(source).filter(([key]) => entry.has(key) === (match[1] === 'entry'));
      return { code: 'export default ' + JSON.stringify(Object.fromEntries(selected)), map: null, moduleType: 'js' };
    },
  };
}
