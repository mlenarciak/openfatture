// Run with Node.js 22.12+ and --experimental-strip-types. No packages, no real invoices.
import { setTimeout as wait } from 'node:timers/promises'

type Row = Record<string, unknown>
class Stop extends Error {}
function check(ok: unknown, detail: string): asserts ok {
  if (!ok) throw new Stop(detail)
}
function row(value: unknown): Row {
  check(value && typeof value === 'object' && !Array.isArray(value), 'Unexpected object')
  return value as Row
}
function testValue(value: unknown, label: string) {
  const data = row(value)
  check(data.livemode === false, 'Expected test mode for ' + label)
  return data
}

async function main() {
  const outcome = process.env.OF_OUTCOME ?? 'RC'
  const expected = { RC: 'delivered', MC: 'not_delivered', NS: 'rejected' } as const
  check(outcome === 'RC' || outcome === 'MC' || outcome === 'NS', 'OF_OUTCOME must be RC, MC or NS')
  const { OPENFATTURE_API_KEY: key, OF_COMPANY: company, OF_REFERENCE: reference } = process.env
  check(key && /^of_test_[a-zA-Z0-9]{38}$/.test(key), 'Set OPENFATTURE_API_KEY to a company test key')
  check(company && /^cmp_[0-9A-HJKMNP-TV-Z]{26}$/.test(company), 'Set OF_COMPANY')
  check(reference && /^demo-[a-zA-Z0-9-]{6,48}$/.test(reference), 'Set OF_REFERENCE to a stable demo-… value')

  async function api(path: string, body?: Row, action?: string) {
    const response = await fetch('https://api.openfatture.com/v1' + path, {
      method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(20000),
      headers: {
        Authorization: 'Bearer ' + key, 'OpenFatture-Version': '2026-12-01',
        'OpenFatture-Company': company!, 'OpenFatture-Mode': 'test', Accept: 'application/json',
        ...(body && { 'Content-Type': 'application/json' }),
        ...(action && { 'Idempotency-Key': reference + '-' + action }),
        ...(action === 'send' && { 'If-Match': '"1"' }),
      },
      ...(body && { body: JSON.stringify(body) }),
    })
    if (!response.ok) {
      const id = response.headers.get('x-request-id') ?? ''
      throw new Stop('HTTP ' + response.status + (/^req_[0-9A-Z]{26}$/.test(id) ? ' ' + id : ''))
    }
    return row(await response.json())
  }

  const credential = testValue((await api('/me')).credential, 'credential')
  const scopes = credential.scopes
  const required = ['company:read', 'invoices:write', 'invoices:issue', 'invoices:send']
  check(credential.type === 'api_key' && credential.kind === 'operational' && credential.agent === false &&
    credential.company === company && Array.isArray(scopes) && required.every(value => scopes.includes(value)) &&
    scopes.every(value => required.includes(value) || value === 'invoices:read'), 'Check key scope and company')
  const business = await api('/company')
  check(business.id === company && business.sandbox_only === true, 'Select a sandbox-only company')
  const settings = testValue(await api('/company/profile?mode=test'), 'profile')
  const profile = row(settings.profile)
  check(settings.company === company && profile.segment === 'societa' && profile.legal_form === 'srl' &&
    profile.tax_regime === 'RF01', 'Select the SRL developer preset')

  const input = {
    client_reference_id: reference, expected_total: '122.00',
    customer: { type: 'it_business', name: 'Cliente Sintetico S.r.l.', vat_number: '12352081991',
      address: { street: 'Via degli Esempi', street_number: '3', postal_code: '20100', city: 'Milano', province: 'MI' },
      delivery: { recipient_code: 'RC00000' } },
    lines: [{ description: 'Servizio di prova ' + outcome, unit_price: '100.00', vat: { rate: '22.00' } }],
  }
  const preview = testValue(await api('/invoices/preview', input), 'preview')
  const breakdown = row(preview.totals)
  const hash = preview.review_hash
  check(preview.object === 'invoice_preview' && breakdown.taxable === '100.00' && breakdown.vat === '22.00' &&
    breakdown.document_total === '122.00' && breakdown.amount_payable === '122.00' &&
    typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash), 'Review the preview')
  let invoice = testValue(await api('/invoices', input, 'draft'), 'draft')
  const id = invoice.id
  check(typeof id === 'string' && /^inv_[0-9A-HJKMNP-TV-Z]{26}$/.test(id), 'Check invoice ID')
  const path = '/invoices/' + id
  function confirm(doc: Row) {
    check(doc.object === 'invoice' && doc.id === id && doc.client_reference_id === reference &&
      row(doc.totals).document_total === '122.00', 'Check the saved invoice')
  }
  confirm(invoice)
  if (invoice.status === 'draft') {
    check(invoice.version === 1 && invoice.review_hash === hash, 'Draft changed. Check the workspace')
    const result = testValue(await api(path + '/send', {
      finalize: true, expected_review_hash: hash, expected_total: '122.00', test_scenario: outcome === 'NS' ? { outcome, errors: ['00423'] } : { outcome },
    }, 'send'), 'send')
    check(result.invoice === id && result.status === 'submitting', 'Check submission in the workspace')
  }
  // An exact repeat can return the existing invoice in a later state. Never queue another send.
  for (let n = 0; n < 10; n++) {
    invoice = testValue(await api(path), 'invoice')
    confirm(invoice)
    if (!['submitting', 'submitted'].includes(String(invoice.status))) break
    if (n < 9) await wait(1000)
  }
  const { number, status } = invoice
  check(typeof number === 'string' && ['submitting', 'submitted', expected[outcome]].includes(String(status)),
    'Review the outcome in the workspace')
  console.log(JSON.stringify({ reference, id, number, outcome, status, total: '122.00', livemode: false }))
}
try { await main() }
catch (issue) {
  console.error(issue instanceof Stop ? issue.message : 'Request interrupted. Check the workspace and reuse the same reference.')
  process.exitCode = 1
}
