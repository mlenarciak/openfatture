import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { codiceFiscaleCheckCharacter, companyFiscalProfileRequestSchema, createSyntheticIdentifiers, forfettarioSettings, tipoCassaList } from '@openfatture/domain';
import { accessible, chooseLanguage, inLanguage } from './support/language';
import { consentStatus, mockSession, NO_COMPANIES } from './support/session';

// PR-30, the M1 pilot journey (roadmap §7 phase 1): an invited forfettario signs up with the invite code, confirms the
// email, accepts the legal texts, picks Path F at the fork, answers two screens, confirms the summary and reaches the
// company home. Sign-up and sign-in run against the mocked user pool (support/cognito-mock.ts) and the real token
// handler, as session.spec.ts does; the /v1 calls after sign-in are mocked, because the local API's /v1 accepts the
// demo token only. Every identifier is synthetic.
const origin = `http://localhost:${process.env.E2E_WEB_PORT || 5173}`;
const cognito = `http://127.0.0.1:${process.env.E2E_COGNITO_PORT || Number(process.env.E2E_API_PORT || 3001) + 5}`;
const config = {
  apiBaseUrl: '', apiV1BaseUrl: '/v1', features: { publicDemo: true, multiTenant: true },
  auth: { mode: 'cognito', domain: cognito, clientId: 'e2e-web-client', redirectUri: `${origin}/auth/callback`, logoutUri: `${origin}/`, signUpEndpoint: `${cognito}/` },
};
const VAT_NUMBER = createSyntheticIdentifiers(3030).partitaIva();
// The synthetic surname code XXX (no real surname gives it) with the name letters of "Mario".
const TAX_CODE = 'XXXMRA80A01H501' + codiceFiscaleCheckCharacter('XXXMRA80A01H501');
// As openapi.v1.yaml's Company (POST /v1/companies) and the Me membership it becomes.
const COMPANY = {
  object: 'company', id: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCD', account: 'acct_01JF9B6Z3V8Q4W2N7R5T0YXKCD', display_name: 'Mario Xx', sandbox_only: false,
  live_status: 'inactive', live_adapter: null, vat_verification: { state: 'unverified' }, created: '2026-12-08T09:00:00.000Z', updated: '2026-12-08T09:00:00.000Z',
};
const MEMBERSHIP = { id: COMPANY.id, account: COMPANY.account, display_name: COMPANY.display_name, live_status: 'inactive', role: 'owner', sandbox_only: false };

/** The /v1 API after sign-in: consents (`accepted` first), /v1/me, and POST /v1/companies, which records its requests. */
async function mockV1(target: BrowserContext | Page, options: { accepted: boolean | 'outdated'; refuseFirst?: boolean }) {
  const state = { accepted: options.accepted, companies: [] as typeof MEMBERSHIP[], consents: [] as unknown[], creates: [] as { key: string | null; body: Record<string, unknown> }[] };
  const headers = { 'Access-Control-Allow-Origin': origin };
  await target.route('**/v1/me/consents', async route => {
    if (route.request().method() === 'POST') { state.consents.push(route.request().postDataJSON()); state.accepted = true; }
    return route.fulfill({ json: consentStatus(state.accepted), headers });
  });
  await target.route('**/v1/me/invitations', route => route.fulfill({ json: { object: 'invitation_inbox', data: [] }, headers }));
  await target.route('**/v1/me', route => route.fulfill({ json: { ...NO_COMPANIES, memberships: { accounts: state.companies.map(company => ({ id: company.account, name: 'Mario Xx', kind: 'standard', role: 'account_owner' })), companies: state.companies } }, headers }));
  await target.route('**/v1/companies', async route => {
    state.creates.push({ key: await route.request().headerValue('idempotency-key'), body: route.request().postDataJSON() as Record<string, unknown> });
    if (options.refuseFirst && state.creates.length === 1) return route.fulfill({ status: 422, headers: { ...headers, 'Content-Type': 'application/problem+json' }, body: JSON.stringify({ type: 'https://openfatture.com/problems/validation_failed', title: 'Dati non validi', status: 422, code: 'validation_failed', detail: 'Alcuni dati non sono validi.', retryable: false, request_id: 'req_synthetic', errors: [{ pointer: '/profile/seat/city', code: 'text_unmappable', detail: 'Il comune contiene caratteri non ammessi.' }] }) });
    state.companies = [MEMBERSHIP];
    return route.fulfill({ status: 201, json: COMPANY, headers });
  });
  await target.route('**/v1/invoices?*', route => route.fulfill({ json: { object: 'list', data: [], has_more: false, next_cursor: null }, headers }));
  await target.route('**/v1/invoices/summary', route => route.fulfill({ json: { object: 'invoice_summary', livemode: false, year: 2026, count: 0, document_total: '0.00', complete: true, by_status: [] }, headers }));
  await target.route('**/api/companies', route => route.fulfill({ json: [] }));
  return state;
}

/** Path F from the fork to the summary (about 13 answers), with axe on every screen. */
async function answerPathF(page: Page) {
  const next = page.getByRole('button', { name: 'Continua' });
  await page.getByRole('radio', { name: /^Partita IVA forfettaria/ }).check();
  await next.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Identità fiscale' })).toBeFocused();
  // Submitting the empty screen names the fields and moves focus to the first one.
  await next.click();
  await expect(page.getByText('Controlla i campi indicati qui sotto.')).toBeVisible();
  await expect(page.getByLabel('Partita IVA', { exact: true })).toBeFocused();
  await accessible(page, 'Path F screen 1 with errors');
  const fields = { 'Partita IVA': VAT_NUMBER, 'Codice fiscale': TAX_CODE, Nome: 'Mario', Cognome: 'Xx', 'Via o piazza': 'Via di Prova', 'Numero civico': '1', CAP: '00100', Comune: 'Roma', Provincia: 'RM' };
  for (const [label, value] of Object.entries(fields)) await page.getByLabel(label, { exact: true }).fill(value);
  await page.getByRole('radio', { name: /^Professionista/ }).check();
  await expect(page.getByLabel('Email dell’attività'), 'pre-filled from the sign-in').toHaveValue('nuova.persona@example.invalid');
  await next.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Come fatturi' })).toBeFocused();
  await page.getByRole('radio', { name: /^Gestione separata INPS/ }).check();
  await page.getByRole('radio', { name: /^Sì, aggiungo il 4%/ }).check();
  await expect(page.getByRole('radio', { name: /^La addebito al cliente/ }), 'the recommended default').toBeChecked();
  await expect(page.getByLabel('Numero della prossima fattura')).toHaveValue('1');
  for (const summary of await page.locator('.why > summary').all()) await summary.click();
  await accessible(page, 'Path F screen 2 with every "why" open');
  await next.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Controlla e conferma' })).toBeFocused();
  await accessible(page, 'Path F summary');
}

test('an invited forfettario signs up, confirms the email, accepts the texts and reaches the company home through Path F', async ({ page, context, request }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await context.route('**/config.json', route => route.fulfill({ json: config }));
  // The terms changed between the sign-up (whose trigger recorded the acceptance) and this first sign-in.
  const api = await mockV1(context, { accepted: 'outdated' });
  await page.goto('/login');
  await page.getByRole('link', { name: 'Crea il tuo account' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Crea il tuo account' })).toBeVisible();
  await accessible(page, 'sign-up form');
  // A wrong invite code: the trigger's refusal in the page's words, nothing lost.
  await page.getByLabel('Codice d’invito').fill('E2E-WRONG');
  await page.getByLabel('Email', { exact: true }).fill('nuova.persona@example.invalid');
  await page.getByLabel('Password', { exact: true }).fill('una frase lunga da ricordare');
  await page.getByRole('checkbox', { name: /^Accetto i termini di servizio/ }).check();
  await page.getByRole('checkbox', { name: /^Approvo specificamente/ }).check();
  await page.getByRole('button', { name: 'Crea l’account' }).click();
  await expect(page.getByRole('alert')).toHaveText('Il codice d’invito non è valido, è scaduto o è già stato usato. Controlla di averlo copiato per intero.');
  await page.getByLabel('Codice d’invito').fill('E2E-INVITE');
  await page.getByRole('button', { name: 'Crea l’account' }).click();
  // The code step: a wrong code, then the right one.
  await expect(page.getByRole('heading', { level: 2, name: 'Controlla la tua email' })).toBeFocused();
  await expect(page.getByText('nuova.persona@example.invalid')).toBeVisible();
  await accessible(page, 'verification code');
  await page.getByLabel('Codice di verifica').fill('654321');
  await page.getByRole('button', { name: 'Conferma l’email' }).click();
  await expect(page.getByRole('alert')).toHaveText('Il codice non è corretto. Controlla le 6 cifre e riprova.');
  await page.getByLabel('Codice di verifica').fill('123456');
  await page.getByRole('button', { name: 'Conferma l’email' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Email confermata' })).toBeFocused();
  const stats = await (await request.get(`${cognito}/__stats`)).json() as { signUps: { email: string; metadata: Record<string, string> }[] };
  expect(stats.signUps.filter(item => item.email === 'nuova.persona@example.invalid').map(item => item.metadata.invite_code)).toEqual(['E2E-WRONG', 'E2E-INVITE']);
  expect(stats.signUps.at(-1)!.metadata).toMatchObject({ terms_version: expect.any(String), privacy_version: expect.any(String), onerous_clauses_version: expect.any(String), locale: 'it' });
  // Sign-in through managed login and the token handler; then the texts, the fork, Path F.
  await page.getByRole('button', { name: 'Accedi e continua' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Abbiamo aggiornato i testi legali' })).toBeVisible();
  await accessible(page, 'legal acceptance');
  await page.getByRole('button', { name: 'Conferma e continua' }).click();
  await expect(page.getByText('Per continuare devi accettare i nuovi termini di servizio.')).toBeVisible();
  for (const checkbox of await page.getByRole('checkbox').all()) await checkbox.check();
  await page.getByRole('button', { name: 'Conferma e continua' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Chi emette le fatture?' })).toBeVisible();
  await expect(page).toHaveURL(`${origin}/onboarding/start`);
  expect(api.consents).toHaveLength(1);
  await expect(page.getByRole('radio', { name: /^Società, studio associato o ente/ })).toBeDisabled();
  await accessible(page, 'fork');
  await answerPathF(page);
  // A reload keeps every answer (the draft is in this tab's sessionStorage).
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Controlla e conferma' })).toBeVisible();
  await expect(page.getByText(TAX_CODE)).toBeVisible();
  await page.getByRole('button', { name: 'Crea la mia attività' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'La tua attività è pronta' })).toBeFocused();
  expect(api.creates).toHaveLength(1);
  const [create] = api.creates;
  expect(create!.key).toMatch(/^.{1,255}$/);
  const profile = create!.body.profile as { forfettario: Record<string, unknown> & { inps_recharge: { enabled: boolean } } };
  expect(create!.body).toMatchObject({ next_invoice_number: 1, profile: { segment: 'forfettario', tax_regime: 'RF19', identity: { vat_number: VAT_NUMBER, tax_code: TAX_CODE }, forfettario: { inps_recharge: { enabled: true }, stamp_duty_policy: 'charge_customer' } } });
  const settings = forfettarioSettings({ ...profile.forfettario, inps_recharge: { enabled: true, rate: '4.00' } }).settings;
  expect(companyFiscalProfileRequestSchema.safeParse({ ...profile, forfettario: settings }).success, 'the API\'s request schema accepts the body').toBe(true);
  expect(await page.evaluate(() => sessionStorage.getItem('openfatture.onboarding')), 'the draft is gone once the company exists').toBeNull();
  await accessible(page, 'Path F done');
  await page.getByRole('link', { name: 'Vai alla tua attività' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Mario Xx' })).toBeVisible();
  await expect(page.locator('.company-heading').getByText('Modalità test', { exact: true })).toBeVisible();
  await expect(page.locator('.test-banner'), 'the test-mode banner of the workspace (PR-40)').toContainText('Niente arriva all’Agenzia delle Entrate');
  await accessible(page, 'company home');
  expect(errors).toEqual([]);
});

for (const locale of ['it', 'en'] as const) {
  test.describe(`sign-up and onboarding screens (${locale})`, () => {
    test.use({ locale: locale === 'it' ? 'it-IT' : 'en-GB' });

    test(`are written in the page's language and pass axe on every screen, Path D included (${locale})`, async ({ page }) => {
      test.setTimeout(120_000);
      const copy = locale === 'it'
        ? { next: 'Continua', fields: { 'Partita IVA': VAT_NUMBER, 'Codice fiscale': TAX_CODE, Nome: 'Mario', Cognome: 'Xx', 'Via o piazza': 'Via di Prova', CAP: '00100', Comune: 'Roma', Provincia: 'RM', 'Email dell’attività': 'studio@example.invalid' }, professional: /^Professionista/, scheme: /^Gestione separata INPS/, summary: 'Controlla e conferma', consents: 'Accetta i testi legali', accept: 'Conferma e continua', done: 'La tua attività è pronta', home: 'Vai alla tua attività' }
        : { next: 'Continue', fields: { 'VAT number (partita IVA)': VAT_NUMBER, 'Tax code (codice fiscale)': TAX_CODE, 'First name': 'Mario', 'Last name': 'Xx', Street: 'Via di Prova', 'Postcode (CAP)': '00100', Municipality: 'Roma', Province: 'RM', 'Business email': 'studio@example.invalid' }, professional: /^Professional/, scheme: /^INPS separate fund/, summary: 'Check and confirm', consents: 'Accept the legal texts', accept: 'Confirm and continue', done: 'Your business is ready', home: 'Go to your business' };
      await chooseLanguage(page, locale);
      await page.route('**/config.json', route => route.fulfill({ json: config }));
      await page.goto('/signup');
      await expect(page.getByRole('heading', { level: 1, name: locale === 'it' ? 'Crea il tuo account' : 'Create your account' })).toBeVisible();
      await page.getByRole('button', { name: locale === 'it' ? 'Crea l’account' : 'Create the account' }).click();
      await inLanguage(page, locale, 'sign-up form with errors');
      await accessible(page, 'sign-up form with errors');
      await page.getByRole('button', { name: locale === 'it' ? 'Inserisci il codice' : 'Enter the code' }).click();
      await inLanguage(page, locale, 'verification code without an email');
      await accessible(page, 'verification code without an email');
      // Signed in, with the texts accepted and no company yet; Path D on.
      await page.unroute('**/config.json');
      await page.route('**/config.json', route => route.fulfill({ json: { ...config, features: { ...config.features, onboarding: { pathD: true } } } }));
      await mockSession(page, 'synthetic-browser-token', origin);
      await mockV1(page, { accepted: false });
      await page.evaluate(() => { sessionStorage.clear(); });
      await page.goto('/');
      // A user who has accepted nothing through the API yet: the first acceptance, its errors announced.
      await expect(page.getByRole('heading', { level: 1, name: copy.consents })).toBeVisible();
      await page.getByRole('button', { name: copy.accept }).click();
      await expect(page.getByRole('checkbox').first()).toBeFocused();
      await inLanguage(page, locale, 'legal acceptance with errors');
      await accessible(page, 'legal acceptance with errors');
      for (const checkbox of await page.getByRole('checkbox').all()) await checkbox.check();
      await page.getByRole('button', { name: copy.accept }).click();
      await expect(page.getByRole('heading', { level: 1, name: locale === 'it' ? 'Chi emette le fatture?' : 'Who issues the invoices?' })).toBeVisible();
      await page.getByRole('button', { name: copy.next }).click();
      await expect(page.getByRole('radio').first()).toBeFocused();
      await expect(page.getByRole('alert')).toBeVisible();
      for (const summary of await page.locator('.side-doors summary').all()) await summary.click();
      await inLanguage(page, locale, 'fork with the side doors open');
      await accessible(page, 'fork with the side doors open');
      await page.getByRole('radio', { name: locale === 'it' ? /^Sto integrando OpenFatture/ : /^I'm integrating OpenFatture/ }).check();
      await page.getByRole('button', { name: locale === 'it' ? 'Continua' : 'Continue' }).click();
      await expect(page.getByRole('heading', { level: 1, name: locale === 'it' ? 'Sandbox per sviluppatori' : 'Developer sandboxes' })).toBeVisible();
      await page.getByRole('button', { name: locale === 'it' ? 'Crea le sandbox' : 'Create the sandboxes' }).click();
      await inLanguage(page, locale, 'Path D with errors');
      await accessible(page, 'Path D with errors');
      await page.getByRole('button', { name: locale === 'it' ? 'Indietro' : 'Back' }).click();
      await page.setViewportSize({ width: 320, height: 720 });
      await page.getByRole('radio', { name: locale === 'it' ? /^Partita IVA forfettaria/ : /^Flat-rate VAT number/ }).check();
      await page.getByRole('button', { name: locale === 'it' ? 'Continua' : 'Continue' }).click();
      await expect(page.getByRole('heading', { level: 1, name: locale === 'it' ? 'Identità fiscale' : 'Tax identity' })).toBeVisible();
      await page.getByRole('button', { name: locale === 'it' ? 'Continua' : 'Continue' }).click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 'Path F screen 1 at 320 px: overflow in px').toBeLessThanOrEqual(0);
      await inLanguage(page, locale, 'Path F screen 1');
      await accessible(page, 'Path F screen 1 at 320 px');
      await page.setViewportSize({ width: 1280, height: 720 });
      for (const [label, value] of Object.entries(copy.fields)) await page.getByLabel(label, { exact: true }).fill(value);
      await page.getByRole('radio', { name: copy.professional }).check();
      await page.getByRole('button', { name: copy.next }).click();
      await page.getByRole('radio', { name: copy.scheme }).check();
      for (const summary of await page.locator('.why > summary').all()) await summary.click();
      await inLanguage(page, locale, 'Path F screen 2');
      await accessible(page, 'Path F screen 2');
      await page.getByRole('button', { name: copy.next }).click();
      await expect(page.getByRole('heading', { level: 1, name: copy.summary })).toBeFocused();
      await expect(page).toHaveTitle(`${copy.summary} · OpenFatture`);
      await inLanguage(page, locale, 'Path F summary');
      await accessible(page, 'Path F summary');
      await page.getByRole('button', { name: locale === 'it' ? 'Crea la mia attività' : 'Create my business' }).click();
      await expect(page.getByRole('heading', { level: 1, name: copy.done })).toBeFocused();
      await inLanguage(page, locale, 'Path F done');
      await accessible(page, 'Path F done');
      // Client-side to the home, on the company just created.
      await page.getByRole('link', { name: copy.home }).click();
      await expect(page.getByRole('heading', { level: 1, name: 'Mario Xx' })).toBeVisible();
      await inLanguage(page, locale, 'company home');
      await accessible(page, 'company home');
    });
  });
}

test('Path F by keyboard alone, with a cassa and the health question; a refusal of the API names the field to fix', async ({ page }) => {
  test.setTimeout(120_000);
  await page.route('**/config.json', route => route.fulfill({ json: config }));
  await mockSession(page, 'synthetic-browser-token', origin);
  const api = await mockV1(page, { accepted: true, refuseFirst: true });
  await page.route('**/v1/meta/codes/tipo_cassa', route => route.fulfill({ json: { object: 'code_list', entries: tipoCassaList.entries }, headers: { 'Access-Control-Allow-Origin': origin } }));
  await page.goto('/');
  const next = page.getByRole('button', { name: 'Continua' });
  await page.getByRole('radio', { name: /^Partita IVA forfettaria/ }).press('Space');
  await next.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Identità fiscale' })).toBeFocused();
  const fields = { 'Partita IVA': VAT_NUMBER, 'Codice fiscale': TAX_CODE, Nome: 'Mario', Cognome: 'Xx', 'Via o piazza': 'Via di Prova', CAP: '00100', Comune: 'Roma', Provincia: 'rm', 'Email dell’attività': 'studio@example.invalid' };
  for (const [label, value] of Object.entries(fields)) await page.getByLabel(label, { exact: true }).pressSequentially(value);
  await page.getByRole('radio', { name: /^Professionista/ }).press('Space');
  await next.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Come fatturi' })).toBeFocused();
  await page.getByRole('radio', { name: /^Una cassa professionale/ }).press('Space');
  const cassa = page.getByLabel('Quale cassa?');
  // Only a freelancer's own fund: not INPS, ENASARCO, the employees' fund, ONAOSI or CASAGIT.
  for (const code of ['TC07', 'TC13', 'TC15', 'TC16', 'TC22']) await expect(cassa.locator(`option[value="${code}"]`)).toHaveCount(0);
  await expect(cassa.locator('option[value="TC09"]')).toHaveText('ENPAM (medici e odontoiatri)');
  await cassa.focus();
  await page.keyboard.type('ENPAM (');
  await expect(cassa).toHaveValue('TC09');
  await page.getByLabel('Contributo integrativo da addebitare (%)').pressSequentially('2');
  // ENPAM is a health cassa: the question is asked, and required.
  await next.press('Enter');
  await expect(page.getByRole('group', { name: 'Fai prestazioni sanitarie?' }).getByText('Scegli una delle opzioni.')).toBeVisible();
  await expect(page.getByRole('radio', { name: /^Sì, sono un professionista sanitario/ })).toBeFocused();
  await page.keyboard.press('Space');
  await accessible(page, 'Path F screen 2 with a cassa');
  await next.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Controlla e conferma' })).toBeFocused();
  const summary = page.locator('.summary-section');
  await expect(summary.getByText('Dove versi i contributi previdenziali?', { exact: true }).locator('xpath=following-sibling::dd[1]')).toHaveText('Una cassa professionale · ENPAM (medici e odontoiatri)');
  await expect(summary.getByText('2.00%')).toBeVisible();
  await expect(summary.getByText('Sì: le fatture a persone private non vanno al Sistema di Interscambio')).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Scelte da confermare con il tuo commercialista' })).toBeVisible();
  await expect(page.getByText(/^Quali prestazioni rientrino nel divieto/)).toBeVisible();
  await accessible(page, 'Path F summary with a cassa');
  // The API refuses the first request: the issue names the field, and "Correggi" opens its screen.
  await page.getByRole('button', { name: 'Crea la mia attività' }).press('Enter');
  const issues = page.getByRole('alert');
  await expect(issues).toContainText('Comune: Il comune contiene caratteri non ammessi.');
  await expect(issues).toBeFocused();
  await issues.getByRole('button', { name: 'Correggi Comune' }).press('Enter');
  // "Correggi" opens the field's screen on the field, with the API's reason on it until the answer changes.
  const city = page.getByLabel('Comune', { exact: true });
  await expect(city).toBeFocused();
  await expect(page.getByText('Il comune contiene caratteri non ammessi.')).toBeVisible();
  await city.press('End');
  await page.keyboard.press('x');
  await page.keyboard.press('Backspace');
  await expect(page.getByText('Il comune contiene caratteri non ammessi.')).toHaveCount(0);
  await next.press('Enter');
  await next.press('Enter');
  await page.getByRole('button', { name: 'Crea la mia attività' }).press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'La tua attività è pronta' })).toBeFocused();
  expect(api.creates).toHaveLength(2);
  expect(api.creates[1]!.key, 'the same body: the same key').toBe(api.creates[0]!.key);
  expect(api.creates[1]!.body).toMatchObject({ profile: { seat: { province: 'RM' }, contacts: { email: 'studio@example.invalid' }, social_security: { scheme: 'cassa', cassa: 'TC09' }, health_professional: true, forfettario: { cassa: { type: 'TC09', rate: '2.00' }, inps_recharge: { enabled: false } } } });
});
