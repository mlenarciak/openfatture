import { afterAll, describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import tsParser from '@typescript-eslint/parser';
import rule from '../eslint-rules/no-literal-ui-text.js';
import { uiTextOptions } from '../eslint.config.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.afterAll = afterAll;
const tester = new RuleTester({ languageOptions: { parser: tsParser, parserOptions: { ecmaFeatures: { jsx: true } } } });
const options = [uiTextOptions];
const literal = (count = 1) => Array.from({ length: count }, () => ({ messageId: 'literal' as const }));

tester.run('no-literal-ui-text', rule, {
  valid: [
    { code: "<p>{t('documents.title')}</p>", options },
    { code: "<Button aria-label={t('common.closeDialog')} className=\"icon-button\" variant=\"ghost\" />", options },
    { code: "<span>{a} · {b} — {c}%</span>", options },
    { code: "<span>{`${money(x)} · ${n}`}</span>", options },
    { code: "<a href=\"/docs/it/\" hrefLang=\"en\" target=\"_blank\" rel=\"noreferrer\">{t('x')}</a>", options },
    { code: "<span>openfatture</span>", options },
    { code: "<Endpoint label=\"RicezioneFatture\" />", options },
    { code: "notify(t('documents.csv.downloaded'))", options },
    { code: "new DemoError(404, 'NOT_FOUND', t('demo.errors.pathUnavailable'))", options },
    { code: "new RangeError(`Unsupported locale: ${value}`)", options },
    { code: "const filters = [['all', 'documents.filters.all']]", options },
  ],
  invalid: [
    { code: '<p>Pagina non trovata</p>', options, errors: literal() },
    { code: "<p>{'Testo'}</p>", options, errors: literal() },
    { code: "<p>{ok ? 'Sì' : 'No'}</p>", options, errors: literal(2) },
    { code: "<p>{overdue && '· Scaduta'}</p>", options, errors: literal() },
    { code: '<Input placeholder="Cerca…" />', options, errors: literal() },
    { code: "<Button aria-label={`Apri documento ${n}`} />", options, errors: literal() },
    { code: '<PageHeader eyebrow="DOCUMENTI" title="Documenti" description="Tutto qui." />', options, errors: literal(3) },
    { code: "notify('Bozza salvata.')", options, errors: literal() },
    { code: "toast.error('Copia non disponibile.')", options, errors: literal() },
    { code: "throw new Error('Configurazione non valida.')", options, errors: literal() },
    { code: "new DemoError(404, 'NOT_FOUND', 'Operazione non disponibile.')", options, errors: literal() },
  ],
});
