import { useState } from 'react';
import { Languages } from 'lucide-react';
import { setLocale, useI18n, type Locale } from '@/i18n';
import { storeLocale } from '@/i18n/locales';
import { Button } from '@/components/ui/button';

export interface SwitchActions { set(locale: Locale): Promise<void>; save(locale: Locale): void; reload(): void }
const pageActions: SwitchActions = { set: locale => setLocale(locale), save: storeLocale, reload: () => location.reload() };

/**
 * Switches the page to `next`; true when it did. The other catalogue is a lazy, hashed chunk: in a tab opened before a
 * deploy it is gone (the deploy prunes old assets), and offline it cannot load. The choice is then saved and the page
 * reloads, so the current index.html loads the current chunk in the chosen language (or the browser says it is offline).
 */
export async function switchLocale(next: Locale, actions: SwitchActions = pageActions): Promise<boolean> {
  try { await actions.set(next); return true; }
  catch { actions.save(next); actions.reload(); return false; }
}

/**
 * The IT/EN switch on every screen (plan §2.1.1 "Language"). It names the other language in that language
 * ("English" on an Italian page, "Italiano" on an English one), marked with `lang` so screen readers pronounce it
 * correctly. On a phone the visible label shrinks to the code ("EN"); the full name stays in the accessible name
 * ("English EN"), so the visible label is always part of it (WCAG 2.5.3). The choice is saved in this browser.
 *
 * While the catalogue loads the button is `aria-disabled`, not `disabled`: a disabled button drops keyboard focus to
 * `<body>`. The polite live region confirms the switch, in the new language.
 */
export function LocaleSwitch() {
  const { locale, t } = useI18n();
  const [pending, setPending] = useState(false);
  const [switched, setSwitched] = useState(false);
  const next = locale === 'it' ? 'en' : 'it';
  async function change() {
    if (pending) return;
    setPending(true);
    try { if (await switchLocale(next)) setSwitched(true); }
    finally { setPending(false); }
  }
  return <>
    <Button variant="ghost" size="sm" className="locale-switch" lang={next} aria-busy={pending || undefined} aria-disabled={pending || undefined} onClick={() => void change()}><Languages data-icon="inline-start" aria-hidden="true" /><span className="locale-name">{t(`locale.${next}`)}</span> <span className="locale-code">{next.toUpperCase()}</span></Button>
    <span className="sr-only" aria-live="polite">{switched ? t('locale.changed') : ''}</span>
  </>;
}
