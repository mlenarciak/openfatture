import type { APIRequestContext, Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { sale, type liveTeam } from './live-team';
import type { Team } from './teams';
import type { Note } from '../../../apps/web/src/features/invoices/delivery-model';

export const nav = (page: Page, live = false) => page.locator('.workspace-nav a[href="' + (live ? '/reale' : '') + '/ddt"]');
export const day = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Rome' }).format(new Date());
export const proposal = (customer: string, reference: string, quantity = '10.00') => ({
  reference, details: {
    date: day(), customer,
    lines: [{ description: 'Quaderno A4', item_code: 'Q-A4', quantity, unit: 'PZ', unit_price: '1.50', vat_rate: '22.00' }],
    shipping: { cause: 'sale', transport_by: 'seller', packages: 1, appearance: 'Cartone', weight_kg: '2.30',
      destination: { ...sale.customer.address, street: 'Via delle Prove', street_number: '17' } },
  },
});
export const approve = (row: Note) => ({
  version: row.version, state_sha256: row.state_sha256, expected_number: row.next_number, reviewed: true, before_departure: true, dedicated_series_checked: true,
});
export const depart = (row: Note) => ({
  version: row.version, state_sha256: row.state_sha256, action: 'dispatched', evidence_checked: true, evidence_sha256: '6'.repeat(64),
});

function flow(company: string, customer: string, post: (path: string, data: object) => Promise<Note>) {
  const register = (reference: string, quantity?: string) => post('/delivery_notes', proposal(customer, reference, quantity));
  const issue = (row: Note) => post('/delivery_notes/' + row.id + '/issue', approve(row));
  const dispatch = (row: Note) => post('/delivery_notes/' + row.id + '/dispatch', depart(row));
  const ready = async (reference: string, quantity?: string) => dispatch(await issue(await register(reference, quantity)));
  return { company, customer, post, register, issue, dispatch, ready };
}
export async function registerTeam(team: Team) {
  const { id } = await team.post('owner', '/companies', { display_name: 'Studio', sandbox_only: true, preset: 'srl' });
  const customer = await team.post('owner', '/customers', sale.customer, id);
  return flow(id, customer.id, (path, data) => team.post('owner', path, data, id));
}
export async function registerLive(t: ReturnType<typeof liveTeam>, company: string, request: APIRequestContext) {
  const headers = t.headers('owner');
  const post = async (path: string, data: object) => {
    const response = await request.post(t.root + path, { headers, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const customer = await post('/customers', sale.customer);
  return flow(company, customer.id, post);
}
