/**
 * Amounts as people type them (plan §2.1.4 "Invoice editor", PR-40): `1.500,00` and `1500.00` both mean 1500 in
 * Italian, `1,500.00` and `1500.00` in English; the API takes decimal strings only (§2.2). The domain's parser never
 * rounds and never goes through floating point.
 */
import type { ComponentProps } from 'react';
import { formatDecimal, formatEuro, parseLocalizedDecimal } from '@openfatture/domain/money';
import { useI18n, type Locale } from '@/i18n';
import { TextField } from '@/components/form-fields';

export type Problem = 'empty' | 'invalid' | 'ambiguous' | 'negative';
export type Parsed = { ok: true; value: string } | { ok: false; reason: Problem };
export type AmountKind = 'price' | 'quantity';
/** A field's text as typed, the decimal string it means (when it means one) and why not. */
export type Amount = { text: string; value?: string; problem?: Problem };

/**
 * A unit price: first as an amount (two decimals, so `1.500` is 1500 in Italian and `1,500` 1500 in English), then
 * with up to 8 decimals (`0,125`). A price below zero (a discount line) is for the API, not this editor.
 */
export function parsePrice(text: string, locale: Locale): Parsed {
  if (!text.trim()) return { ok: false, reason: 'empty' };
  let result = parseLocalizedDecimal(text, 'amount', locale);
  if (!result.ok && result.error.reason === 'too_many_decimals') result = parseLocalizedDecimal(text, 'unit_price', locale);
  if (!result.ok) return { ok: false, reason: 'invalid' };
  return result.value.startsWith('-') ? { ok: false, reason: 'negative' } : result;
}

/** A quantity (up to 8 decimals, never negative): `1.500` in Italian could be 1500 or a pasted 1.5, so it is asked again. */
export function parseQuantity(text: string, locale: Locale): Parsed {
  if (!text.trim()) return { ok: false, reason: 'empty' };
  const result = parseLocalizedDecimal(text, 'quantity', locale);
  if (result.ok) return result;
  return { ok: false, reason: result.error.reason === 'ambiguous' ? 'ambiguous' : /^\s*[-−]/.test(text) ? 'negative' : 'invalid' };
}

/**
 * A decimal string in the page's language: prices with at least two decimals (`1500` → `1.500,00`); quantities as
 * written and without a thousands separator, since `1.500` would read as ambiguous when typed again.
 */
export function formatAmount(value: string, locale: Locale, kind: AmountKind): string {
  if (kind === 'price') return formatDecimal(value, locale, { minimumFractionDigits: 2 });
  const [integer, fraction = ''] = formatDecimal(value, 'en').replace(/,/g, '').split('.');
  const trimmed = fraction.replace(/0+$/, '');
  return trimmed ? `${integer}${locale === 'it' ? ',' : '.'}${trimmed}` : integer!;
}
/** A price typed like `1.125` (`1,125` in English): read as thousands, which the field then says, in case 3 decimals were meant. */
export const readAsThousands = (text: string, locale: Locale) => (locale === 'it' ? /^\s*\d{1,3}(\.\d{3})+\s*$/ : /^\s*\d{1,3}(,\d{3})+\s*$/).test(text);

/** What `text` means as a `kind`. */
export function typed(text: string, locale: Locale, kind: AmountKind): Amount {
  const parsed = (kind === 'price' ? parsePrice : parseQuantity)(text, locale);
  return parsed.ok ? { text, value: parsed.value } : { text, problem: parsed.reason };
}
/** On leaving the field: a valid amount is written back in the page's format (`1500` → `1.500,00`). */
export const settled = (amount: Amount, locale: Locale, kind: AmountKind): Amount => (amount.value ? { text: formatAmount(amount.value, locale, kind), value: amount.value } : amount);
/** An amount from the API, in the page's format. */
export const fromValue = (value: string | undefined, locale: Locale, kind: AmountKind): Amount => (value ? { text: formatAmount(value, locale, kind), value } : { text: '', problem: 'empty' });

/** An API amount (`1042.00`) in euro: `1.042,00 €` / `€1,042.00`. Anything that is not an amount is shown as received. */
export function euro(value: string | undefined, locale: Locale): string {
  if (value === undefined) return '';
  try { return formatEuro(value, locale); } catch { return value; }
}

/** A price or quantity field: the numeric keyboard on phones, the text as typed, written back in the page's format on leaving. */
export function AmountField({ kind, amount, onAmount, ...field }: { kind: AmountKind; amount: Amount; onAmount: (amount: Amount) => void; label: string; hint?: string; error?: string } & Omit<ComponentProps<'input'>, 'value' | 'onChange'>) {
  const { locale, t } = useI18n();
  const hint = kind === 'price' && amount.value && readAsThousands(amount.text, locale) ? t('invoices.editor.line.priceRead', { amount: euro(amount.value, locale) }) : field.hint;
  return <TextField inputMode="decimal" autoComplete="off" spellCheck={false} {...field} hint={hint} value={amount.text} onChange={event => onAmount(typed(event.target.value, locale, kind))} onBlur={event => { onAmount(settled(amount, locale, kind)); field.onBlur?.(event); }} />;
}
