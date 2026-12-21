// Real API and FatturaPA renderer, fictional RF19 company, memory ledger and artifacts.
// No transport or worker consumes the in-memory job. No network service receives a document.
import { handle } from '@openfatture/fatturapa-worker/handler';
import { MemoryKV } from '@openfatture/storage';
import { MemoryArtifacts } from '../../../apps/api/src/artifacts.js';
import { changeDirectBinding, tenantScope } from '../../../apps/api/src/repo/index.js';
import { harness, pathF } from '../../../apps/api/test/support/companies.js';

const h = harness(new MemoryKV(), { now: () => new Date(), worker: handle, artifacts: new MemoryArtifacts(), directSdi: true, dispatchJob: () => {} });
const identity = { ...pathF().profile.identity, vat_number: '12345678903', tax_code: 'RSSMRA85T10A562S' };
const company = await h.create('owner', pathF({ profile: { identity } }));
const scope = tenantScope({ account: company.account, company: company.id, mode: 'live' });
if (process.argv.includes('--active')) await changeDirectBinding(h.repository, scope, {
  action: 'activate', vat: identity.vat_number, taxCode: identity.tax_code, evidenceSha256: 'a'.repeat(64),
  companyVersion: (await h.repository.company(scope))!.version, profileVersion: (await h.repository.profile(scope))!.version,
}, new Date());

const api = await h.app.listen({ port: 0, host: '127.0.0.1' });
console.info(JSON.stringify({ api, company: company.id }));
