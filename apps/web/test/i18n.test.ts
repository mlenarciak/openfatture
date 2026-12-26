import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import it_ from '../src/i18n/it.json';
import en from '../src/i18n/en.json';
import glossary from '../src/i18n/glossary.json';
import { LocalizedError, errorMessage, getI18n, initI18n, interpolate, loadCatalogue, setLocale, subscribeLocale, t, translate, type MessageKey } from '../src/i18n';
import { LOCALE_STORAGE_KEY, detectLocale } from '../src/i18n/locales';
import { Trans, parseMarkup } from '../src/i18n/trans';
import { switchLocale } from '../src/components/locale-switch';

type Tree = { [key: string]: string | Tree };
const leaves = (tree: Tree, prefix = ''): [string, string | Tree][] => Object.entries(tree).flatMap(([key, value]) =>
  typeof value === 'string' || typeof (value as Tree).other === 'string' ? [[`${prefix}${key}`, value] as [string, string | Tree]] : leaves(value as Tree, `${prefix}${key}.`));
const italian = new Map(leaves(it_ as Tree));
const english = new Map(leaves(en as Tree));
const texts = (message: string | Tree) => typeof message === 'string' ? [message] : Object.values(message) as string[];
const placeholders = (message: string | Tree) => [...new Set(texts(message).flatMap(text => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1])))].sort();
const markup = (message: string | Tree) => texts(message).flatMap(text => [...text.matchAll(/<\/?\w+\s*\/?>/g)].map(match => match[0])).sort();

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return { get length() { return values.size; }, clear() { values.clear(); }, getItem: key => values.get(key) ?? null, key: index => [...values.keys()][index] ?? null, removeItem(key) { values.delete(key); }, setItem(key, value) { values.set(key, String(value)); } };
}

beforeAll(async () => { await loadCatalogue('en'); await setLocale('it', { persist: false }); });
afterEach(async () => { vi.unstubAllGlobals(); await setLocale('it', { persist: false }); });

describe('catalogues', () => {
  it('have the same keys in Italian and English', () => {
    expect([...english.keys()].sort()).toEqual([...italian.keys()].sort());
    expect(italian.size).toBeGreaterThan(400);
  });

  it('have the same placeholders, plural forms and inline markup for every key, and no empty message', () => {
    for (const [key, message] of italian) {
      const other = english.get(key)!;
      expect(placeholders(other), key).toEqual(placeholders(message));
      expect(markup(other), key).toEqual(markup(message));
      expect(typeof other, key).toBe(typeof message);
      if (typeof message !== 'string') {
        expect(Object.keys(other as Tree).sort(), key).toEqual(Object.keys(message).sort());
        expect(Object.keys(message), key).toContain('other');
      }
      for (const text of [...texts(message), ...texts(other)]) expect(text.trim(), key).not.toBe('');
    }
  });

  it('use the glossary: an Italian term is matched by its English term [R:ux-benchmark §7.12]', () => {
    const word = (term: string) => new RegExp(`(^|[^\\p{L}])${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}])`, 'iu');
    let matched = 0;
    for (const { it: itTerm, en: enTerm } of glossary.terms) {
      for (const [key, message] of italian) {
        if (!texts(message).some(text => word(itTerm).test(text))) continue;
        matched += 1;
        expect(texts(english.get(key)!).join(' '), `${key} uses "${itTerm}"`).toMatch(word(enTerm.replace(/ \(.*\)$/, '')));
      }
    }
    expect(matched).toBeGreaterThan(3);
  });
});

describe('translation', () => {
  it('fills placeholders, groups numbers by locale and leaves unknown placeholders visible', () => {
    expect(translate('it', 'overview.welcome', { company: 'Studio Esempio' })).toBe('Benvenuto nel tuo spazio, Studio Esempio. Ecco come sta andando.');
    expect(translate('en', 'overview.welcome', { company: 'Studio Esempio' })).toBe("Welcome to your workspace, Studio Esempio. Here's how things are going.");
    expect(interpolate('it', '{n} righe', { n: 12500 })).toBe('12.500 righe');
    expect(interpolate('en', '{n} lines', { n: 12500 })).toBe('12,500 lines');
    expect(interpolate('en', '{missing} stays', {})).toBe('{missing} stays');
  });

  it('chooses plural forms with Intl.PluralRules', () => {
    expect(translate('it', 'documents.shown', { count: 1 })).toBe('1 documento visualizzato');
    expect(translate('it', 'documents.shown', { count: 0 })).toBe('0 documenti visualizzati');
    expect(translate('it', 'documents.shown', { count: 3 })).toBe('3 documenti visualizzati');
    expect(translate('en', 'sdi.peerCertificate.inDays', { count: 1 })).toBe('in 1 day');
    expect(translate('en', 'sdi.peerCertificate.inDays', { count: 23 })).toBe('in 23 days');
  });

  it('returns the key itself for an unknown key, so a gap is visible rather than blank', () => {
    expect(translate('en', 'no.such.key' as MessageKey)).toBe('no.such.key');
  });

  it('switches every reader: t(), the snapshot, subscribers, <html lang> and the title', async () => {
    const element = { lang: 'it' };
    const description = { setAttribute: vi.fn() };
    vi.stubGlobal('document', { documentElement: element, title: '', querySelector: () => description });
    vi.stubGlobal('localStorage', memoryStorage());
    const listener = vi.fn();
    const unsubscribe = subscribeLocale(listener);
    await setLocale('en');
    unsubscribe();
    expect(t('common.retry')).toBe('Try again');
    expect(getI18n().locale).toBe('en');
    expect(listener).toHaveBeenCalledOnce();
    expect(element.lang).toBe('en');
    expect((document as unknown as { title: string }).title).toBe(en.meta.title);
    expect(description.setAttribute).toHaveBeenCalledWith('content', en.meta.description);
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en');
  });

  it('writes a LocalizedError again in the language of the screen that shows it', async () => {
    const error = new LocalizedError('auth.sessionNotFound');
    expect(error.message).toBe('Sessione di accesso non trovata. Ripeti l’accesso.');
    await setLocale('en', { persist: false });
    expect(errorMessage(error)).toBe('Sign-in session not found. Sign in again.');
    expect(errorMessage(new Error('Service temporarily unavailable'))).toBe('Service temporarily unavailable');
  });
});

describe('locale detection', () => {
  it('starts in Italian whatever the browser language, unless the visitor chose English (ux-benchmark §7.1)', async () => {
    vi.stubGlobal('navigator', { language: 'en-US', languages: ['en-US'] });
    const storage = memoryStorage();
    vi.stubGlobal('localStorage', storage);
    expect(detectLocale()).toBe('it');
    storage.setItem(LOCALE_STORAGE_KEY, 'en');
    expect(detectLocale()).toBe('en');
    storage.setItem(LOCALE_STORAGE_KEY, 'klingon');
    expect(detectLocale()).toBe('it');
    vi.stubGlobal('localStorage', { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } });
    expect(detectLocale()).toBe('it');
    vi.stubGlobal('document', undefined);
    await expect(initI18n()).resolves.toBe('it');
  });

  it('starts in the other language when the chosen catalogue cannot be downloaded', async () => {
    vi.resetModules();
    vi.doMock('../src/i18n/en-entry', () => { throw new Error('chunk en-stale.js: 404'); });
    try {
      vi.stubGlobal('document', undefined);
      vi.stubGlobal('localStorage', memoryStorage());
      localStorage.setItem(LOCALE_STORAGE_KEY, 'en');
      const fresh = await import('../src/i18n');
      await expect(fresh.initI18n()).resolves.toBe('it');
      expect(fresh.t('common.retry')).toBe('Riprova');
      // The start-up fallback does not overwrite the visitor's choice.
      expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('en');
    } finally {
      vi.doUnmock('../src/i18n/en-entry');
      vi.resetModules();
    }
  });
});

describe('locale switch', () => {
  const actions = (set: () => Promise<void>) => ({ set: vi.fn(set), save: vi.fn(), reload: vi.fn() });

  it('switches in place when the catalogue loads', async () => {
    const page = actions(async () => {});
    await expect(switchLocale('en', page)).resolves.toBe(true);
    expect(page.set).toHaveBeenCalledWith('en');
    expect(page.save).not.toHaveBeenCalled();
    expect(page.reload).not.toHaveBeenCalled();
  });

  it('saves the choice and reloads when the catalogue chunk is gone (a deploy pruned it) or offline', async () => {
    const page = actions(async () => { throw new TypeError('Failed to fetch dynamically imported module: /assets/en-stale.js'); });
    await expect(switchLocale('en', page)).resolves.toBe(false);
    expect(page.save).toHaveBeenCalledWith('en');
    expect(page.reload).toHaveBeenCalledOnce();
  });
});

describe('inline markup', () => {
  it('parses nested and self-closing tags and keeps malformed markup as text', () => {
    expect(parseMarkup('a<br/>b<accent>c <code>d</code></accent>')).toEqual(['a', { tag: 'br', children: [] }, 'b', { tag: 'accent', children: ['c ', { tag: 'code', children: ['d'] }] }]);
    expect(parseMarkup('x <b>unclosed')).toEqual(['x ', '<b>', 'unclosed']);
    expect(parseMarkup('stray </i> end')).toEqual(['stray ', '</i>', ' end']);
  });

  it('renders mapped elements, drops unknown tags to their text and never turns a parameter into markup', async () => {
    const html = renderToStaticMarkup(createElement(Trans, { k: 'sdi.production.disabledDetail', components: { code: createElement('code') } }));
    expect(html).toContain('<code>/prod/RicezioneFatture</code>');
    expect(html).not.toContain('&lt;code&gt;');
    const title = renderToStaticMarkup(createElement(Trans, { k: 'public.hero.title', components: { br: createElement('br') } }));
    expect(title).toBe('La tua fattura<br/>in chiaro.');
    await setLocale('en', { persist: false });
    const english = renderToStaticMarkup(createElement(Trans, { k: 'public.login.title', components: { br: createElement('br'), accent: createElement('span', { className: 'accent' }) } }));
    expect(english).toBe('Welcome back.<br/>Let’s pick up<br/><span class="accent">from here.</span>');
    const injected = renderToStaticMarkup(createElement(Trans, { k: 'overview.welcome', params: { company: '<b>Evil</b>' }, components: { b: createElement('b') } }));
    expect(injected).toContain('&lt;b&gt;Evil&lt;/b&gt;');
  });
});

describe('public and signed-in language payloads', () => {
  it('splits the complete dictionaries into disjoint parts in each language', async () => {
    const parts = [
      { all: it_, first: (await import('../src/i18n/it-entry')).default, rest: (await import('../src/i18n/it-workspace')).default },
      { all: en, first: (await import('../src/i18n/en-entry')).default, rest: (await import('../src/i18n/en-workspace')).default },
    ];
    for (const { all, first, rest } of parts) {
      expect(first.public).toEqual(all.public);
      expect(first.signup).toEqual(all.signup);
      expect(first.invoices).toBeUndefined();
      expect(rest.invoices).toEqual(all.invoices);
      expect(rest.teamTerm).toEqual(all.teamTerm);
      expect(Object.keys(first).filter(section => Object.hasOwn(rest, section))).toEqual([]);
      expect({ ...first, ...rest }).toEqual(all);
    }
  });

  it('keeps public switching light and blocks a signed-in language switch until the complete catalogue loads', async () => {
    vi.resetModules();
    const fresh = await import('../src/i18n');
    await fresh.initI18n(true);
    await fresh.setLocale('en', { persist: false });
    expect(fresh.lookup('en', 'common.retry')).toEqual(en.common.retry);
    expect(fresh.lookup('en', 'access.invite')).toBeUndefined();
    await fresh.openWorkspace();
    expect(fresh.lookup('en', 'access.invite')).toEqual(en.access.invite);
    const duringSwitch: string[] = [];
    const stop = fresh.subscribeLocale(() => duringSwitch.push(fresh.t('access.invite')));
    await fresh.setLocale('it', { persist: false });
    expect(duringSwitch).toEqual([it_.access.invite]);
    stop();
  });

  it('loads the workspace language even when the session opens during a public switch', async () => {
    vi.resetModules();
    const fresh = await import('../src/i18n');
    await fresh.initI18n(true);
    const switching = fresh.setLocale('en', { persist: false });
    await Promise.all([fresh.openWorkspace(), switching]);
    expect(fresh.t('access.invite')).toBe(en.access.invite);
  });
});
