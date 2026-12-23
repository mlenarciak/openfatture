import { expect } from 'vitest';
import { publicEvent, type PublicEvent } from '../../src/repo/webhooks.js';
import { books } from './books.js';

type Outcome = 'RC' | 'MC' | 'NS' | 'TF' | 'delay';
type Read = { version: number; revision: number; status: string; fiscal_issuance: string; sdi: { best_attempt: number } };

/** Generate the public examples from the real test provider, invoice reads and public feed. Only IDs are normalized. */
export async function examples() {
  const cases = [];
  for (const [index, outcome] of (['RC', 'MC', 'NS', 'TF', 'delay'] as Outcome[]).entries()) {
    const t = await books();
    const id = await t.draft();
    const invoice = 'inv_01JF9B6Z3V8Q4W2N7R5T0YXKC' + index;
    const company = 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKC' + index;
    const read = ({ version, revision, status, fiscal_issuance, sdi }: Read) => ({
      object: 'invoice', id: invoice, livemode: false, version, revision, status, fiscal_issuance, sdi: { best_attempt: sdi.best_attempt },
    });
    const first = read(await t.deliver(id, { test_scenario: outcome === 'delay' ? { outcome: 'MC', delay: 'P1D' }
      : { outcome, ...(outcome === 'NS' ? { errors: ['00423'] } : {}) } }));
    let last = first;
    if (outcome === 'TF') {
      expect(first.status).toBe('transmission_failed');
      t.advance(0.1);
      last = read(await t.deliver(id, { finalize: false, test_scenario: { outcome: 'RC' } }));
    }
    if (outcome === 'delay') {
      expect(first.status).toBe('submitted');
      t.advance(0.5);
      const response = await t.post('/v1/test_helpers/invoices/' + id + '/sdi_notifications', { type: 'RC' });
      expect(response.statusCode).toBe(202);
      await t.drain();
      last = read((await t.get(t.doc(id))).json());
      expect(last.status).toBe('delivered');
    }
    const feed = await t.get('/v1/events?limit=50');
    expect(feed.statusCode).toBe(200);
    expect(feed.json().has_more).toBe(false);
    const events = (feed.json().data as PublicEvent[]).filter(event => event.data.id === id).map((event, n) => {
      expect(event.company).toBe(t.company.id);
      expect(event.livemode).toBe(false);
      return publicEvent.parse({ ...event, company, id: 'evt_01JF9B6Z3V8Q4W2N7R5T0YX' + index + String(n).padStart(2, '0'),
        data: { ...event.data, id: invoice } });
    });
    function arrival(type: PublicEvent['type'], source: 'webhook' | 'poll' = 'webhook', state = last, attempt = last.sdi.best_attempt) {
      const row = events.find(e => e.type === type && e.data.attempt === attempt);
      expect(row).toBeDefined();
      return { event: row!.id, source, read: state };
    }
    const delivered = () => arrival('invoice.delivered');
    const receipt = () => arrival('sdi_notification.received');
    const name = {
      RC: 'out_of_order', MC: 'missing_webhook', NS: 'duplicate', TF: 'earlier_attempt', delay: 'late_receipt',
    }[outcome];
    const arrivals = {
      RC: () => [delivered(), receipt(), arrival('invoice.submitted'), arrival('invoice.queued'), arrival('invoice.delivered', 'poll')],
      MC: () => [arrival('invoice.queued'), arrival('invoice.not_delivered', 'poll'), receipt()],
      NS: () => [receipt(), receipt(), arrival('invoice.rejected'), arrival('invoice.rejected', 'poll')],
      TF: () => [arrival('invoice.transmission_failed', 'webhook', first, 1), delivered(),
        arrival('invoice.queued', 'poll', first, 1), arrival('invoice.transmission_failed', 'poll', last, 1)],
      delay: () => [arrival('invoice.submitted', 'webhook', first), receipt(), delivered(), arrival('invoice.submitted', 'poll')],
    }[outcome]();
    const used = new Set(arrivals.map(a => a.event));
    cases.push({ name, company, invoice, events: events.filter(e => used.has(e.id)), arrivals,
      expected: { stored: used.size, duplicates: arrivals.length - used.size, invoice: last } });
  }
  return { object: 'event_recovery_examples.v1', cases };
}
