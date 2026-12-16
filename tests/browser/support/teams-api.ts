// Used only by the multi-user Playwright fixture, with anonymous loopback port and memory storage.
// The verifier supplies synthetic users with test mailboxes. No external email or VAT lookup.
import { handle } from '@openfatture/fatturapa-worker/handler';
import { harness, pathF } from '../../../apps/api/test/support/companies.js';

const h = harness(undefined, { now: () => new Date(), worker: handle });
const company = await h.create('anna', pathF({ display_name: 'Studio Navigli' }));
const api = await h.app.listen({ port: 0, host: '127.0.0.1' });
console.info(JSON.stringify({ api, company: company.id }));
