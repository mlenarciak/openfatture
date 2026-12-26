// Real API and FatturaPA renderer, fictional RF19 or RF01 business, memory ledger and artifacts.
// No transport or worker consumes the in-memory job. No network service receives a document.
import { handle } from '@openfatture/fatturapa-worker/handler';
import { MemoryKV } from '@openfatture/storage';
import { MemoryArtifacts } from '../../../apps/api/src/artifacts.js';
import { changeDirectBinding, tenantScope } from '../../../apps/api/src/repo/index.js';
import { limitedCompany } from './limited-company.js';
import { harness, pathF } from '../../../apps/api/test/support/companies.js';

let elapsed = 0;
const h = harness(new MemoryKV(), {
  webhookAlerts: process.argv.includes('--webhook-alerts'),
  now: () => new Date(Date.now() + elapsed), worker: handle, artifacts: new MemoryArtifacts(), directSdi: true, recipientCode: 'XY123AB',
  dispatchJob: () => { if (process.argv.includes('--age-queue')) elapsed = 31 * 60_000; },
});
const srl = process.argv.includes('--srl') ? limitedCompany() : undefined;
const identity = srl?.identity ?? { ...pathF().profile.identity, vat_number: '12345678903', tax_code: 'RSSMRA85T10A562S' };
const company = await h.create('owner', srl ? { profile: srl } : pathF({ profile: { identity } }));
const scope = tenantScope({ account: company.account, company: company.id, mode: 'live' });
if (process.argv.includes('--active')) await changeDirectBinding(h.repository, scope, {
  action: 'activate', vat: identity.vat_number, taxCode: identity.tax_code, evidenceSha256: 'a'.repeat(64),
  companyVersion: (await h.repository.company(scope))!.version, profileVersion: (await h.repository.profile(scope))!.version,
}, new Date());

if (process.argv.includes('--second-company')) {
  const ordinary = limitedCompany();
  const vat = '01234567897';
  const client = await h.create('owner', { display_name: 'Zeta SRL', profile: {
    ...ordinary, identity: { ...ordinary.identity, name: { denomination: 'Zeta SRL' }, vat_number: vat, tax_code: vat },
  } });
  const selected = tenantScope({ account: client.account, company: client.id, mode: 'live' });
  await changeDirectBinding(h.repository, selected, {
    action: 'activate', vat, taxCode: vat, evidenceSha256: 'b'.repeat(64),
    companyVersion: (await h.repository.company(selected))!.version, profileVersion: (await h.repository.profile(selected))!.version,
  }, new Date());
}

const api = await h.app.listen({ port: 0, host: '127.0.0.1' });
console.info(JSON.stringify({ api, company: company.id }));
