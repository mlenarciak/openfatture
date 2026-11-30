import { useState } from 'react';
import { Languages } from 'lucide-react';
import { setLocale, useI18n } from '@/i18n';
import { Button } from '@/components/ui/button';

/**
 * The IT/EN switch on every screen (plan §2.1.1 "Language"). It names the other language in that language
 * ("English" on an Italian page, "Italiano" on an English one), marked with `lang` so screen readers pronounce it
 * correctly. On a phone the visible label shrinks to the code ("EN"); the full name stays in the accessible name
 * ("English EN"), so the visible label is always part of it (WCAG 2.5.3). The choice is saved in this browser.
 */
export function LocaleSwitch() {
  const { locale, t } = useI18n();
  const [pending, setPending] = useState(false);
  const next = locale === 'it' ? 'en' : 'it';
  async function change() {
    setPending(true);
    // If the other catalogue cannot load (offline), the page simply stays in its current language.
    try { await setLocale(next); } catch { /* Keep the current language. */ } finally { setPending(false); }
  }
  return <Button variant="ghost" size="sm" className="locale-switch" lang={next} aria-busy={pending || undefined} disabled={pending} onClick={() => void change()}><Languages data-icon="inline-start" aria-hidden="true" /><span className="locale-name">{t(`locale.${next}`)}</span> <span className="locale-code">{next.toUpperCase()}</span></Button>;
}
