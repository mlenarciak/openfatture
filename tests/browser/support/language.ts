import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

// The language and accessibility checks of every screen (plan §8.0 "Accessibility", PR-16): axe in both locales, no
// catalogue key and no sentence of the other language on screen.
export type Locale = 'it' | 'en';
// A catalogue key that reached the screen untranslated, such as "documents.title" (but not a dotted name inside a host
// or storage key that a legal text quotes, such as openfatture.auth.eu-south-1.amazoncognito.com).
export const RAW_KEY = /(?<![\w.-])(?:common|shell|srl|monitor|profile|workspace|access|developers|invoices|customers|overview|documents|clients|payments|connections|sdi|public|demo|auth|errors|locale|theme|brand|meta|legal|signup|onboarding|consents|home|documentKind|documentStatus|paymentMethod|bulkType|integrationStatus)\.[a-z][A-Za-z]+/;

type Tree = { [key: string]: string | Tree };
const texts = (tree: Tree): string[] => Object.values(tree).flatMap(value => typeof value === 'string' ? [value] : texts(value));
const catalogue = (locale: Locale) => texts(JSON.parse(readFileSync(path.join(process.cwd(), 'apps/web/src/i18n', `${locale}.json`), 'utf8')) as Tree);
/** Sentences of the other language's catalogue that this language does not also use (without placeholders or markup). */
function foreignSentences(locale: Locale): string[] {
  const own = new Set(catalogue(locale));
  return catalogue(locale === 'it' ? 'en' : 'it').filter(text => !own.has(text) && !/[{<]/.test(text) && /\s/.test(text.trim()) && text.length >= 8);
}
export const foreign = { it: foreignSentences('it'), en: foreignSentences('en') };
// Libraries' default screen-reader labels that are English whatever the page (shadcn/Radix).
const LIBRARY_DEFAULTS = /^(?:Notifications|Close toast|Close|Toggle|Loading)\b/;

/** Saves the language choice before the page loads, as the switch does. Without it the app starts in Italian. */
export async function chooseLanguage(page: Page, locale: Locale) {
  await page.addInitScript(choice => { if (!sessionStorage.getItem('e2e.locale-set')) { localStorage.setItem('openfatture.locale', choice); sessionStorage.setItem('e2e.locale-set', '1'); } }, locale);
}
export async function accessible(page: Page, where: string) {
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  expect(result.violations.map(({ id, nodes }) => ({ where, id, nodes: nodes.map(node => ({ target: node.target, reason: node.failureSummary })) }))).toEqual([]);
}
/** No catalogue key, no sentence of the other language and no English library default reaches the screen or its labels. */
export async function inLanguage(page: Page, locale: Locale, where: string) {
  const { text, labels } = await page.evaluate(() => ({
    text: document.body.innerText,
    labels: [...document.querySelectorAll('[aria-label],[title],[placeholder]')].flatMap(element => ['aria-label', 'title', 'placeholder'].map(name => element.getAttribute(name) ?? '').filter(Boolean)),
  }));
  expect(text, where).not.toMatch(RAW_KEY);
  expect(foreign[locale].filter(sentence => text.includes(sentence) || labels.includes(sentence)), `${where}: other-language copy`).toEqual([]);
  if (locale === 'it') expect(labels.filter(label => LIBRARY_DEFAULTS.test(label)), `${where}: English library labels`).toEqual([]);
}
