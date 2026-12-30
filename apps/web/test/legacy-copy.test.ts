import { beforeAll, describe, expect, it } from 'vitest';
import type { BulkJob, DashboardActivity, Integration } from '@openfatture/domain';
import { loadCatalogue, translate, type MessageKey, type MessageParams } from '../src/i18n';
import { activityText } from '../src/features/overview/overview-page';
import { integrationText, jobMessage } from '../src/features/connections/connections-page';

// Text that the legacy /api sends in Italian is written in the page's language from stable identifiers (review of
// PR #19): integration ids, the bulk-request state and the structured fields of activity entries.
const en = (key: MessageKey, params?: MessageParams) => translate('en', key, params);
const ITALIAN = /\b(?:Canale|collaudo|Servizi massivi|Fatture|Corrispettivi|Elenchi|Conservazione|Bozza|Documento|Pagamento|Richiesta|Necessari)\b/;
beforeAll(async () => { await loadCatalogue('it'); await loadCatalogue('en'); });

// The legacy /api's integrations and messages as apps/api/src/app.ts sends them.
const integrations: Integration[] = [
  { id: 'sdi-channel', name: 'Canale SdI · collaudo', status: 'not_configured', description: 'Ricezione SOAP sul canale di collaudo. Nessun invio reale da questa schermata.', capabilities: ['Fatture di test', 'Notifiche di test'] },
  { id: 'sdicoop', name: 'Agenzia delle Entrate · SMTS', status: 'not_configured', description: 'Servizi massivi: richieste locali, nessun collegamento al canale accreditato.', capabilities: ['Download fatture', 'Corrispettivi', 'Elenchi bollo A/B'] },
  { id: 'conservation', name: 'Conservazione digitale', status: 'unavailable', description: 'Per la conservazione consigliamo il servizio gratuito dell’Agenzia delle Entrate, da attivare sul suo portale.', capabilities: [] },
];

describe('legacy /api text in the page language', () => {
  it('writes the three known integrations from the catalogue by id, and matches the server copy in Italian', () => {
    for (const integration of integrations) {
      const english = integrationText(integration, en, false);
      expect(english.lang).toBeUndefined();
      expect(`${english.name} ${english.description} ${english.capabilities.join(' ')}`).not.toMatch(ITALIAN);
      expect(integrationText(integration, (key, params) => translate('it', key, params), false)).toEqual({ name: integration.name, description: integration.description, capabilities: integration.capabilities });
    }
    expect(integrationText(integrations[1]!, en, false).capabilities).toEqual(['Invoice download', 'Daily receipts', 'Stamp duty lists A/B']);
  });

  it('keeps the server text, marked Italian, for an unknown integration, and the demo text as written', () => {
    const unknown = { ...integrations[0]!, id: 'future-channel' } as unknown as Integration;
    expect(integrationText(unknown, en, false)).toMatchObject({ name: 'Canale SdI · collaudo', lang: 'it' });
    expect(integrationText(integrations[0]!, en, true)).toEqual({ name: integrations[0]!.name, description: integrations[0]!.description, capabilities: integrations[0]!.capabilities });
  });

  it('writes activity entries from their structured fields, and keeps an older label marked Italian', () => {
    const base = { id: 'a1', date: '2026-11-12T10:00:00.000Z' };
    const entries: DashboardActivity[] = [
      { ...base, type: 'document', label: 'Bozza creata · 004/2026 · Studio Esempio', number: '004/2026', clientName: 'Studio Esempio', status: 'draft' },
      { ...base, type: 'document', label: 'Documento · 003/2026 · Studio Esempio', number: '003/2026', clientName: 'Studio Esempio', status: 'ready' },
      { ...base, type: 'payment', label: 'Pagamento registrato · 002/2026', number: '002/2026' },
      { ...base, type: 'bulk', label: 'Richiesta massiva salvata' },
    ];
    expect(entries.map(entry => activityText(entry, en, false))).toEqual([
      { text: 'Draft created · 004/2026 · Studio Esempio' }, { text: 'Document · 003/2026 · Studio Esempio' }, { text: 'Payment recorded · 002/2026' }, { text: 'Bulk request saved' },
    ]);
    expect(entries.map(entry => activityText(entry, (key, params) => translate('it', key, params), false).text)).toEqual(entries.map(entry => entry.label));
    expect(activityText({ ...base, type: 'payment', label: 'Pagamento registrato · 002/2026' }, en, false)).toEqual({ text: 'Pagamento registrato · 002/2026', lang: 'it' });
    expect(activityText({ ...base, type: 'payment', label: 'Demo payment recorded · 002/2026' }, en, true)).toEqual({ text: 'Demo payment recorded · 002/2026' });
  });

  it('writes the bulk-request details from its state', () => {
    const job: BulkJob = { id: 'j1', type: 'invoice_download', dateFrom: '2026-10-01', dateTo: '2026-11-01', status: 'awaiting_configuration', createdAt: '2026-11-12T10:00:00.000Z', records: 0, message: 'Richiesta locale. Necessari canale SdICoop accreditato, certificati, deleghe e XML firmato. Nessuna richiesta inviata all’Agenzia.' };
    expect(jobMessage(job, en, false).text).not.toMatch(ITALIAN);
    expect(jobMessage(job, (key, params) => translate('it', key, params), false).text).toBe(job.message);
    expect(jobMessage({ ...job, message: 'DEMO: request saved only in this tab.' }, en, true).text).toBe('DEMO: request saved only in this tab.');
  });
});
