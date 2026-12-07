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
    { code: "new RangeError('unsupported_locale')", options },
    { code: "<NativeSelectOption value=\"bank_transfer\">{t('paymentMethod.bank_transfer')}</NativeSelectOption>", options },
    { code: "<ToggleGroupItem value=\"overdue\">{t('payments.filters.overdue')}</ToggleGroupItem>", options },
    { code: "<Input name=\"recipientCode\" defaultValue=\"0000000\" />", options },
    { code: "<input type=\"hidden\" name=\"mode\" value=\"test\" />", options },
    { code: "<Input value={country} disabled />", options },
    { code: "toast.promise(save(), { loading: t('x.loading'), success: t('x.done'), error: t('x.failed') })", options },
    { code: "<p>{t('documents.total') + ': ' + n}</p>", options },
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
    // String concatenation, value props, more notification calls and error types (review of PR #19).
    { code: "<p>{'Totale: ' + n}</p>", options, errors: literal() },
    { code: "<input aria-label={'Cerca ' + name} />", options, errors: literal() },
    { code: "toast.info('Operazione completata')", options, errors: literal() },
    { code: "toast.warning('Attenzione al bollo')", options, errors: literal() },
    { code: "notifyToast.info('Salvato')", options, errors: literal() },
    { code: "toast.promise(save(), { loading: 'Salvataggio…', success: t('x.done'), error: 'Errore' })", options, errors: literal(2) },
    { code: "throw new TypeError('Qualcosa è andato storto')", options, errors: literal() },
    { code: "new RangeError(`Unsupported locale: ${value}`)", options, errors: literal() },
    { code: '<Foo text="Testo visibile" />', options, errors: literal() },
    { code: '<Input value="Italia" disabled />', options, errors: literal() },
    { code: '<Input defaultValue="Via Roma 1" />', options, errors: literal() },
    { code: '<input type="submit" value="Invia" />', options, errors: literal() },
  ],
});
