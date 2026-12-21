import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import { test, expect, type Page } from '@playwright/test';
import { uploadForm, type Form } from '../../apps/api/src/review-files';
import { accessible, chooseLanguage, inLanguage } from './support/language';
import { config as personalConfig, personalPage } from './support/personal';
import type { components } from '../../apps/web/src/api/v1-schema';

const origin = 'https://test-private-inbox.s3.eu-south-1.amazonaws.com';
const id = 'vfy_01JZ8X2Q4M7N3P5R6S7T8V9W0X';
const data = (side: number) => ({
  name: 'sensitive-original-name-' + side + '.jpg', mimeType: 'image/jpeg', buffer: Buffer.from([255, 216, 255, side, 255, 217]),
});
const digest = (side: number) => createHash('sha256').update(data(side).buffer).digest('hex');
const pdf = { name: 'sensitive-original-name.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.6 synthetic test') };
async function open(page: Page, locale: 'it' | 'en' = 'it', hosted = false) {
  await chooseLanguage(page, locale);
  const { owner, company, fiscal, control } = await personalPage(page);
  await page.route('**/config.json', route => route.fulfill({ json: { ...personalConfig, reviewUploadOrigin: origin } }));
  const reviews: { status: components['schemas']['VatReview']['status']; redirect: boolean; abort: boolean } = { status: 'none', redirect: false, abort: false };
  const writes: string[] = [], posts: string[] = [], sent: string[] = [];
  const identity = { active: false, started: false, outcome: 'capture' as 'capture' | 'unsafe' | 'processing' | 'verified' | 'rejected' };
  let signed: Form[] = [];
  const reply = () => ({ object: 'vat_review', company: owner.id, profile_version: fiscal.version, enabled: true,
    ...(reviews.status === 'none' ? {} : { id }), status: reviews.status,
    ...(hosted ? { identity_available: true, identity_pending: identity.active && reviews.status === 'pending',
      identity_started: identity.started && reviews.status === 'pending' } : {}),
    can_withdraw: ['pending', 'uploading', 'changed', 'expired'].includes(reviews.status),
    expires_at: ['pending', 'uploading'].includes(reviews.status) ? new Date(Date.now() + 86400000).toISOString() : null });
  // WebKit's inspector omits the file bytes in multipart bodies. Read the actual browser
  // request on loopback. Only the exact fixture origin is redirected, with the original options.
  const path = '/' + randomUUID();
  const captures: { headers: IncomingHttpHeaders; bytes: Buffer }[] = [];
  const server = createServer(async (req, res) => {
    if (req.url !== path || req.method !== 'POST') { res.writeHead(404).end(); return; }
    posts.push(origin + '/');
    if (reviews.abort) { req.socket.destroy(); return; }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    captures.push({ headers: req.headers, bytes: Buffer.concat(chunks) });
    res.writeHead(204, { 'Access-Control-Allow-Origin': 'http://localhost:' + (process.env.E2E_WEB_PORT || 5173) }).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  page.once('close', () => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('test server unavailable');
  await page.route(/^https:\/\/[^/]+\.s3\.eu-south-1\.amazonaws\.com\//, route => route.abort());
  await page.addInitScript(({ expected, local }) => {
    const fetch = window.fetch.bind(window);
    window.fetch = (url, init) => fetch(url === expected ? local : url, init);
  }, { expected: origin + '/', local: 'http://127.0.0.1:' + address.port + path });
  async function checkUploads() {
    expect(captures).toHaveLength(signed.length);
    for (const [i, { headers, bytes }] of captures.entries()) {
      for (const header of ['authorization', 'cookie', 'referer', 'openfatture-version', 'openfatture-company', 'openfatture-mode']) expect(headers[header]).toBeUndefined();
      const raw = bytes.toString('latin1');
      const parts = await new Response(new Uint8Array(bytes), { headers: { 'Content-Type': headers['content-type']! } }).formData();
      const expected = signed[i]!;
      expect([...parts.keys()]).toEqual([...Object.keys(expected.fields), 'file']);
      for (const [field, value] of Object.entries(expected.fields)) expect(parts.get(field)).toBe(value);
      const file = parts.get('file') as File;
      expect(file.name).toBe('document');
      expect(createHash('sha256').update(new Uint8Array(await file.arrayBuffer())).digest('base64')).toBe(expected.fields['x-amz-checksum-sha256']);
      expect(raw).not.toContain('sensitive-original-name');
      expect(raw).toContain('filename="document"');
      expect(raw).not.toContain(owner.id);
      expect(raw).not.toContain(fiscal.profile.identity.vat_number);
    }
  }
  await page.route(/\/v1\/company\/vat_review(?:\/uploads)?$/, async route => {
    const request = route.request();
    if (control.denied) return route.fulfill({ status: 401, json: {} });
    expect(request.headers()['openfatture-company']).toBe(owner.id);
    expect(request.headers()['openfatture-mode']).toBe('live');
    if (request.method() === 'GET') return route.fulfill({ json: reply() });
    expect(request.method()).toBe('POST');
    if (request.url().endsWith('/uploads')) {
      const body = request.postDataJSON() as components['schemas']['PrepareVatReviewRequest'];
      sent.push(JSON.stringify(body));
      identity.active = body.proof === 'identity';
      if (identity.active) {
        expect(body.identity_consent).toBe('selfie-v1');
        expect(body.files).toEqual([{ slot: 'certificate', bytes: pdf.buffer.byteLength, content_type: 'application/pdf',
          sha256: createHash('sha256').update(pdf.buffer).digest('hex') }]);
      } else {
        expect(body.identity_consent).toBeUndefined();
        expect(body.files.map(f => f.sha256)).toEqual(body.files.map((_, i) => digest(i + 1)));
      }
      expect(body.profile_version).toBe(fiscal.version);
      expect(body.acknowledge).toBe(true);
      writes.push('prepare');
      reviews.status = 'uploading';
      const now = new Date();
      signed = body.files.map(file => uploadForm('test-private-inbox', 'eu-south-1', {
        accessKeyId: 'fixture-id', secretAccessKey: 'fixture-secret', sessionToken: 'short-lived-fixture',
      }, now, id, file));
      if (reviews.redirect) signed[1]!.url = origin.replace('test-private', 'other') + '/';
      return route.fulfill({ json: { id, company: owner.id, object: 'vat_review_upload',
        expires_at: new Date(now.getTime() + 600000).toISOString(), forms: signed } });
    }
    const body = request.postDataJSON();
    expect(body.id).toBe(id);
    if (body.action === 'identify') {
      expect(identity.active).toBe(true);
      expect(body).toEqual({ action: 'identify', id });
      writes.push('identify');
      identity.started = true;
      if (identity.outcome === 'verified' || identity.outcome === 'rejected') {
        company.vat_verification.state = reviews.status = identity.outcome;
      }
      const capture_url = identity.outcome === 'capture' ? 'https://verify.stripe.com/start/shortLivedExample'
        : identity.outcome === 'unsafe' ? 'https://verify.stripe.com.attacker.invalid/start/foo' : undefined;
      return route.fulfill({ json: { ...reply(), capture_url } });
    }
    expect(['withdraw', 'submit']).toContain(body.action);
    writes.push(body.action);
    reviews.status = body.action === 'submit' ? 'pending' : 'withdrawn';
    company.vat_verification.state = body.action === 'submit' ? 'pending' : 'unverified';
    return route.fulfill({ json: reply() });
  });
  await page.goto('/');
  await page.getByRole('link', { name: locale === 'it' ? 'Verifica per l’invio reale' : 'Check live sending' }).click();
  await page.locator(hosted ? '#review-selfie-consent' : '#vat-review-front').waitFor({ state: 'attached' });
  return { identity, reviews, writes, posts, sent, fiscal, control, company, checkUploads };
}
async function select(page: Page, certificate = true) {
  await page.locator('#vat-review-front').setInputFiles(data(1));
  await page.locator('#vat-review-back').setInputFiles(data(2));
  if (certificate) await page.locator('#vat-review-certificate').setInputFiles(data(3));
  await page.locator('#review-ack').check();
}
for (const locale of ['it', 'en'] as const) {
  test('private owner submits and withdraws with ' + (locale === 'it' ? 'manual number' : 'certificate'), async ({ page }) => {
    const it = locale === 'it';
    await page.setViewportSize({ width: it ? 360 : 1280, height: 900 });
    const { fiscal, writes, posts, sent, checkUploads } = await open(page, locale);
    await accessible(page, 'verification controls');
    await inLanguage(page, locale, 'verification controls');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    const submit = page.getByRole('button', { name: it ? 'Invia per la verifica' : 'Submit for review' });
    if (it) {
      await page.getByText('Inserisci il numero', { exact: true }).click();
      await page.locator('#review-number').fill('00000000000');
      await expect(submit).toBeDisabled();
      await page.locator('#review-number').fill(fiscal.profile.identity.vat_number);
    }
    await select(page, !it);
    await accessible(page, 'selected documents');
    await inLanguage(page, locale, 'selected documents');
    expect(writes).toEqual([]);
    expect(posts).toEqual([]);
    await submit.click();
    const withdraw = page.getByRole('button', { name: it ? 'Ritira richiesta' : 'Withdraw request' });
    await expect(withdraw).toBeVisible();
    expect(writes).toEqual(['prepare', 'submit']);
    expect(posts).toEqual(Array(it ? 2 : 3).fill(origin + '/'));
    await checkUploads();
    expect(sent[0]).not.toContain('sensitive-original-name');
    expect(JSON.parse(sent[0]!).vat_number).toBe(it ? fiscal.profile.identity.vat_number : undefined);
    expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain('proof/');
    await withdraw.click();
    await page.getByRole('button', { name: it ? 'Ritira e cancella i file' : 'Withdraw and delete files' }).click();
    await expect(submit).toBeVisible();
    expect(writes).toEqual(['prepare', 'submit', 'withdraw']);
    await expect(page.locator('#review-ack')).not.toBeChecked();
  });
}

test('rejects duplicate or disguised files locally, never uploads to another destination', async ({ page }) => {
  const { writes, posts, reviews } = await open(page);
  await select(page);
  const submit = page.getByRole('button', { name: 'Invia per la verifica' });
  await page.locator('#vat-review-front').setInputFiles(data(2));
  await submit.click();
  await expect(page.getByRole('alert')).toContainText('due volte');
  await page.locator('#vat-review-front').setInputFiles({ ...data(1), buffer: Buffer.from('not an image') });
  await submit.click();
  await expect(page.getByRole('alert')).toContainText('formato');
  expect(writes).toEqual([]);
  reviews.redirect = true;
  await page.locator('#vat-review-front').setInputFiles(data(1));
  await submit.click();
  await expect(page.getByRole('alert')).toContainText('Destinazione');
  expect(writes).toEqual(['prepare']);
  expect(posts).toEqual([]);
});
test('an interrupted upload can be discarded and restarted, and access loss hides the form', async ({ page }) => {
  const { writes, posts, reviews, control } = await open(page);
  reviews.abort = true;
  await select(page);
  await page.getByRole('button', { name: 'Invia per la verifica' }).click();
  await expect(page.getByRole('alert')).toContainText('Connessione');
  expect(writes).toEqual(['prepare']);
  expect(posts).toHaveLength(1);
  const refresh = page.getByRole('button', { name: 'Controlla di nuovo' });
  page.once('dialog', dialog => dialog.accept());
  await refresh.click();
  await page.getByText('Scarta e ricomincia').click();
  await page.getByRole('button', { name: 'Ritira e cancella i file' }).click();
  await expect(page.locator('#review-ack')).toBeVisible();
  expect(writes).toEqual(['prepare', 'withdraw']);
  control.denied = true;
  await refresh.click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.locator('.evidence-form')).toHaveCount(0);
});

test('the mobile picker supports replacement and removal without uploading and warns before losing local edits', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 900 });
  const { writes, posts } = await open(page);
  await select(page);
  await page.getByRole('button', { name: 'Rimuovi Fronte' }).click();
  await page.getByRole('button', { name: 'Invia per la verifica' }).click();
  await expect(page.getByRole('alert')).toContainText('Seleziona tutti i file');
  const front = page.locator('#vat-review-front');
  await front.setInputFiles(data(1));
  page.once('dialog', dialog => dialog.dismiss());
  await page.getByRole('button', { name: 'Controlla di nuovo' }).click();
  await expect(page.getByRole('button', { name: 'Rimuovi Fronte' })).toBeVisible();
  expect(writes).toEqual([]);
  expect(posts).toEqual([]);
});

test('a verification decision has its own screen and never offers real sending or another upload', async ({ page }) => {
  const { company, reviews, writes, posts } = await open(page);
  company.vat_verification.state = 'verified';
  reviews.status = 'verified';
  await page.getByRole('button', { name: 'Controlla di nuovo' }).click();
  await expect(page.getByText('Partita IVA verificata', { exact: true })).toBeVisible();
  await expect(page.getByText(/L’invio reale è ancora disattivato/)).toBeVisible();
  await expect(page.locator('input[type=file]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Scarica il riferimento' })).toHaveCount(0);
  await accessible(page, 'verification accepted, mandate still required');
  expect(writes).toEqual([]);
  expect(posts).toEqual([]);
});

test('after a profile change an owner can discard stale documents without reapplying', async ({ page }) => {
  const { company, reviews, writes, posts } = await open(page, 'en');
  company.vat_verification.state = 'pending';
  reviews.status = 'changed';
  await page.getByRole('button', { name: 'Check again' }).click();
  await expect(page.getByText(/These documents can no longer be reviewed/)).toBeVisible();
  await expect(page.locator('input[type=file]')).toHaveCount(0);
  await page.getByRole('button', { name: /Discard/ }).click();
  await page.getByRole('button', { name: 'Withdraw and delete files' }).click();
  await expect(page.getByRole('button', { name: 'Submit for review' })).toBeVisible();
  expect(writes).toEqual(['withdraw']);
  expect(posts).toEqual([]);
});

for (const locale of ['it', 'en'] as const) {
  test('optional selfie only uploads a signed PDF descriptor and checks a server result · ' + locale, async ({ page }) => {
    const it = locale === 'it';
    await page.setViewportSize({ width: it ? 360 : 1280, height: 900 });
    const { identity, writes, posts, checkUploads, sent } = await open(page, locale, true);
    await accessible(page, 'optional identity comparison');
    await inLanguage(page, locale, 'optional identity comparison');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    const submit = page.getByRole('button', { name: it ? 'Carica il certificato' : 'Upload certificate' });
    await expect(page.locator('#vat-review-front')).toHaveCount(0);
    await expect(page.locator('#review-selfie-consent')).not.toBeChecked();
    const certificate = page.locator('#vat-review-certificate');
    await expect(certificate).toHaveAttribute('accept', 'application/pdf');
    await certificate.setInputFiles(pdf);
    await page.locator('#review-ack').check();
    await submit.click();
    await expect(page.getByRole('alert')).toContainText(it ? 'separatamente' : 'separate consent');
    expect(writes).toEqual([]);
    await page.locator('#review-selfie-consent').check();
    await certificate.setInputFiles(data(1));
    await submit.click();
    await expect(page.getByRole('alert')).toContainText('PDF');
    expect(writes).toEqual([]);
    await certificate.setInputFiles(pdf);
    await submit.click();
    const start = page.getByRole('button', { name: /Stripe Identity/ });
    await expect(start).toBeVisible();
    await accessible(page, 'identity continuation');
    expect(writes).toEqual(['prepare', 'submit']);
    expect(posts).toHaveLength(1);
    expect(sent[0]).not.toContain('sensitive-original-name');
    await checkUploads();
    identity.outcome = 'processing';
    await start.click();
    const check = page.getByRole('button', { name: it ? 'Controlla l’esito o riprendi' : 'Check result or resume' });
    await expect(check).toBeVisible();
    expect(writes).toEqual(['prepare', 'submit', 'identify']);
    identity.outcome = it ? 'verified' : 'rejected';
    await check.click();
    if (it) {
      await expect(page.getByRole('heading', { name: 'Attivazione del canale' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Apri le fatture reali' })).toHaveCount(0);
    } else {
      await expect(page.getByText(/request a human review/)).toBeVisible();
      await expect(page.locator('#vat-review-front')).toBeAttached();
      await expect(page.locator('#review-selfie-consent')).toHaveCount(0);
    }
    expect(writes).toEqual(['prepare', 'submit', 'identify', 'identify']);
  });
}

test('selfie is optional, changing route drops consent, and an unsafe redirect is refused', async ({ page }) => {
  const { identity, writes } = await open(page, 'en', true);
  await page.locator('#vat-review-certificate').setInputFiles(pdf);
  await page.locator('#review-ack').check();
  await page.locator('#review-selfie-consent').check();
  await page.getByText('Without a selfie', { exact: true }).click();
  await expect(page.locator('#review-ack')).not.toBeChecked();
  await expect(page.locator('#vat-review-front')).toBeAttached();
  await page.getByText('With a selfie', { exact: true }).click();
  await expect(page.locator('#review-selfie-consent')).not.toBeChecked();
  await expect(page.locator('#vat-review-certificate')).toHaveValue('');
  await page.locator('#vat-review-certificate').setInputFiles(pdf);
  await page.locator('#review-ack').check();
  await page.locator('#review-selfie-consent').check();
  await page.getByRole('button', { name: 'Upload certificate' }).click();
  identity.outcome = 'unsafe';
  await page.getByRole('button', { name: /Stripe Identity/ }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  expect(await page.content()).not.toContain('attacker.invalid');
  await page.getByRole('button', { name: 'Withdraw request' }).click();
  await page.getByRole('button', { name: 'Withdraw and delete files' }).click();
  await expect(page.locator('#review-selfie-consent')).not.toBeChecked();
  expect(writes).toEqual(['prepare', 'submit', 'identify', 'withdraw']);
});

test('the hosted link is used once without credentials or a referrer and return does not auto-approve', async ({ page }) => {
  const { writes } = await open(page, 'en', true);
  const initial = new URL(page.url()).origin;
  let visits = 0;
  await page.route('https://verify.stripe.com/**', async route => {
    visits++;
    const req = route.request();
    expect(req.url()).toBe('https://verify.stripe.com/start/shortLivedExample');
    for (const header of ['authorization', 'cookie', 'referer', 'openfatture-company']) expect(req.headers()[header]).toBeUndefined();
    return route.fulfill({ contentType: 'text/html', body: '<a href="' + initial + '/">Return</a>' });
  });
  await page.locator('#vat-review-certificate').setInputFiles(pdf);
  await page.locator('#review-ack').check();
  await page.locator('#review-selfie-consent').check();
  await page.getByRole('button', { name: 'Upload certificate' }).click();
  await page.getByRole('button', { name: /Stripe Identity/ }).click();
  await page.getByText('Return', { exact: true }).click();
  await page.getByRole('link', { name: 'Check live sending' }).click();
  await expect(page.getByRole('button', { name: 'Check result or resume' })).toBeVisible();
  expect(writes).toEqual(['prepare', 'submit', 'identify']);
  expect(visits).toBe(1);
  expect(await page.content()).not.toContain('shortLivedExample');
});
