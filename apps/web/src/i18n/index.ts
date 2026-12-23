/**
 * The web app's translations (plan §8.2 PR-16).
 *
 * - `it.json` is the source catalogue and the type of every key; `en.json` has exactly the same keys
 *   (enforced by the type below and by test/i18n.test.ts). Terms follow `glossary.json` [R:ux-benchmark §7.12].
 * - The selected language loads its public messages alongside config.json. The signed-in and demo
 *   screens wait for the remaining messages before rendering. Switching loads the parts needed on that page.
 * - A message is a string with `{name}` placeholders, or plural forms (`one`, `other`, …) chosen by
 *   `Intl.PluralRules` from the `count` parameter. Inline markup such as `<code>…</code>` is rendered by `<Trans>`.
 * - Components read `useI18n()`, which re-renders them on a switch. Code outside React (errors thrown by the
 *   API and auth modules, the browser demo) calls `t()`, which reads the current locale at call time.
 */
import { useSyncExternalStore } from 'react';
import type it from './it.json';
import { createFormatters, INTL_LOCALE, type Formatters } from './format';
import { DEFAULT_LOCALE, detectLocale, isLocale, storeLocale, type Locale } from './locales';

export { LOCALES, DEFAULT_LOCALE, isLocale, type Locale } from './locales';
export { INTL_LOCALE, ROME_TIME_ZONE, type DateStyle, type Formatters } from './format';

export type Messages = typeof it;
export type PluralForms = { other: string } & Partial<Record<Exclude<Intl.LDMLPluralRule, 'other'>, string>>;
type Leaves<T, Prefix extends string = ''> = {
  [K in keyof T & string]: T[K] extends string ? `${Prefix}${K}` : T[K] extends { other: string } ? `${Prefix}${K}` : Leaves<T[K], `${Prefix}${K}.`>
}[keyof T & string];
/** Every message key, as a dotted path into `it.json`. */
export type MessageKey = Leaves<Messages>;
export type MessageParams = Record<string, string | number>;

type Part = Partial<Messages>;
type Parity<T extends Messages> = Messages extends T ? true : never;
export type CompleteTranslation = Parity<typeof import('./en.json')>;

const catalogues: Partial<Record<Locale, Part>> = {};
const complete = new Set<Locale>();
const entry = { it: () => import('./it-entry'), en: () => import('./en-entry') };
const workspace = { it: () => import('./it-workspace'), en: () => import('./en-workspace') };
let full = true;

/** The raw template of `key` in `locale`, falling back to Italian when that is loaded. Undefined for an unknown key. */
export function lookup(locale: Locale, key: string): string | PluralForms | undefined {
  const find = (messages: Part | undefined) => key.split('.').reduce<unknown>((node, part) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined), messages);
  const found = find(catalogues[locale]) ?? find(catalogues[DEFAULT_LOCALE]);
  return typeof found === 'string' || (found && typeof found === 'object' && typeof (found as PluralForms).other === 'string') ? found as string | PluralForms : undefined;
}

/** The template of `key` with its plural form chosen, before `{placeholders}` are filled. */
export function template(locale: Locale, key: string, params?: MessageParams): string {
  const message = lookup(locale, key);
  if (message === undefined) {
    if (import.meta.env?.DEV && (catalogues[locale] || catalogues[DEFAULT_LOCALE])) console.warn(`i18n: missing message "${key}"`);
    return key;
  }
  if (typeof message === 'string') return message;
  const count = Number(params?.count);
  return message[new Intl.PluralRules(locale).select(Number.isFinite(count) ? count : 0)] ?? message.other;
}

/** Fills `{name}` placeholders; numbers get the locale's digit grouping (from four digits, as amounts). Unknown placeholders stay as written. */
export function interpolate(locale: Locale, text: string, params?: MessageParams): string {
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = params[name];
    if (value === undefined) return match;
    return typeof value === 'number' ? new Intl.NumberFormat(INTL_LOCALE[locale], { useGrouping: 'always' }).format(value) : value;
  });
}

export function translate(locale: Locale, key: MessageKey, params?: MessageParams): string {
  return interpolate(locale, template(locale, key, params), params);
}

export interface I18n extends Formatters {
  locale: Locale;
  t(key: MessageKey, params?: MessageParams): string;
}

function snapshotFor(locale: Locale): I18n {
  return { locale, t: (key, params) => translate(locale, key, params), ...createFormatters(locale) };
}

let current: I18n = snapshotFor(DEFAULT_LOCALE);
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const getSnapshot = () => current;

/** The current locale, its translator and its formatters. Re-renders the component when the locale changes. */
export function useI18n(): I18n {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
/** Calls `listener` after every locale switch; returns the unsubscribe function. */
export function subscribeLocale(listener: () => void): () => void { return subscribe(listener); }
/** For code outside React: translates with the locale current at call time. */
export function t(key: MessageKey, params?: MessageParams): string { return current.t(key, params); }
export function getLocale(): Locale { return current.locale; }
export function getI18n(): I18n { return current; }

/** `<html lang>`, the title and the description follow the locale (WCAG 3.1.1, ux-benchmark §7.11). */
function applyToDocument(i18n: I18n) {
  if (typeof document === 'undefined' || !document.documentElement) return;
  document.documentElement.lang = i18n.locale;
  document.title = i18n.t('meta.title');
  document.querySelector('meta[name="description"]')?.setAttribute('content', i18n.t('meta.description'));
}

async function loadEntry(locale: Locale) {
  if (catalogues[locale]) return;
  const { default: messages } = await entry[locale]();
  catalogues[locale] ??= messages;
}

export async function loadCatalogue(locale: Locale): Promise<void> {
  await loadEntry(locale);
  if (!complete.has(locale)) {
    const { default: messages } = await workspace[locale]();
    catalogues[locale] = { ...catalogues[locale], ...messages };
    complete.add(locale);
  }
}

/** From this point a locale change must finish loading both parts before notifying any screen. */
export async function openWorkspace() {
  full = true;
  await loadCatalogue(current.locale);
}

/** Switches the language; `persist: false` keeps a choice for this page only (used at start-up). */
export async function setLocale(locale: Locale, { persist = true }: { persist?: boolean } = {}): Promise<void> {
  if (!isLocale(locale)) throw new RangeError(`unsupported_locale:${String(locale)}`); // A programming error, never shown.
  await loadEntry(locale);
  // A workspace can start loading while a public language switch is in flight.
  if (full) await loadCatalogue(locale);
  current = snapshotFor(locale);
  if (persist) storeLocale(locale);
  applyToDocument(current);
  for (const listener of listeners) listener();
}

/**
 * Start-up: the saved choice, else Italian. If that catalogue cannot load, the
 * other one is tried; if neither loads (the network is gone), it rejects and the caller shows a static message.
 */
export async function initI18n(publicEntry = false): Promise<Locale> {
  full = !publicEntry;
  const locale = detectLocale();
  try { await setLocale(locale, { persist: false }); }
  catch { await setLocale(locale === 'it' ? 'en' : 'it', { persist: false }); }
  return current.locale;
}

/**
 * An error whose message is a catalogue entry. `message` is written at throw time; `errorMessage()` writes it again
 * in the current language, so a screen that shows the error follows a later switch (and an error thrown before the
 * catalogue loaded still reads correctly).
 */
export class LocalizedError extends Error {
  constructor(readonly key: MessageKey, readonly params?: MessageParams) {
    super(t(key, params));
    this.name = 'LocalizedError';
  }
}

/**
 * Problems the API gateway or the edge ACL write are English only (a gateway response cannot read Accept-Language):
 * the page says them in its own words.
 */
const GATEWAY_PROBLEMS: Record<string, MessageKey> = {
  request_blocked: 'errors.blocked', rate_limited: 'errors.rateLimited',
  internal_error: 'errors.internal', bad_gateway: 'errors.internal', service_unavailable: 'errors.internal', gateway_timeout: 'errors.internal',
};

/** The message of `error` in the language of `i18n` (the current one by default). */
export function errorMessage(error: unknown, i18n: I18n = current): string {
  if (error instanceof LocalizedError) return i18n.t(error.key, error.params);
  const code = (error as { problem?: { code?: unknown } } | null | undefined)?.problem?.code;
  if (typeof code === 'string' && GATEWAY_PROBLEMS[code]) return i18n.t(GATEWAY_PROBLEMS[code]);
  return error instanceof Error ? error.message : String(error);
}
