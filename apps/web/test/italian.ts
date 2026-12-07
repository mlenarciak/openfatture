/**
 * Loads the Italian catalogue into the current instance of the i18n module (a fresh one after `vi.resetModules()`),
 * as `initI18n()` does at start-up in the browser. The assertions in these tests read the Italian copy.
 */
export async function useItalian(): Promise<void> {
  const { setLocale } = await import('../src/i18n');
  await setLocale('it', { persist: false });
}
