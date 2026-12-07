import { rulePackFor } from '@openfatture/domain';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CATALOGUE_FILE, renderCatalogue } from '../scripts/gen-catalogue.js';
import {
  allowedHosts, ARUBA_HOSTS, assertArubaEndpoints, assertEnvironment, assertLatencyAllowance, assertSubmitOptions, EnvironmentMatrixError, hostKind, idempotencyKey, looksLikeSandboxValue,
  SANDBOX_CAPABILITIES, sandboxProvider, sandboxReference, SubmitOptionsError,
} from '../src/index.js';

const PROD = `https://${ARUBA_HOSTS.production.ws}/services/invoice/upload`;
const DEMO = `https://${ARUBA_HOSTS.demo.ws}/services/invoice/upload`;
const reasonOf = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error instanceof EnvironmentMatrixError ? [error.reason, error.message] : ['other', String(error)];
  }
  return ['passed', ''];
};

describe('the environment matrix (SEC-07)', () => {
  it('rejects (prod, live, demo host) and (dev, live, prod host)', () => {
    expect(() => assertEnvironment({ stage: 'prod', mode: 'live', host: DEMO, flags: { aruba_enabled: true } })).toThrow(EnvironmentMatrixError);
    expect(() => assertEnvironment({ stage: 'dev', mode: 'live', host: PROD, flags: { aruba_demo: true } })).toThrow(EnvironmentMatrixError);
  });

  it('allows exactly the documented combinations, behind their flags', () => {
    expect(assertEnvironment({ stage: 'prod', mode: 'live', host: PROD, flags: { aruba_enabled: true } })).toBe('aruba_production');
    expect(() => assertEnvironment({ stage: 'prod', mode: 'live', host: PROD })).toThrow(/flag_off/);
    expect(assertEnvironment({ stage: 'prod', mode: 'live', host: 'manual' })).toBe('manual');
    expect(assertEnvironment({ stage: 'dev', mode: 'live', host: `https://${ARUBA_HOSTS.demo.auth}/auth/signin`, flags: { aruba_demo: true } })).toBe('aruba_demo');
    expect(assertEnvironment({ stage: 'ci', mode: 'live', host: DEMO })).toBe('aruba_demo');
    expect(assertEnvironment({ stage: 'selfhost', mode: 'live', host: 'pec' })).toBe('pec');
    for (const stage of ['prod', 'dev', 'selfhost'] as const) {
      expect(allowedHosts(stage, 'test', { aruba_enabled: true, aruba_demo: true })).toEqual(['sandbox']);
      expect(() => assertEnvironment({ stage, mode: 'test', host: PROD, flags: { aruba_enabled: true } })).toThrow(/not_allowed/);
    }
    expect(() => assertEnvironment({ stage: 'prod', mode: 'live', host: 'sandbox' })).toThrow(/not_allowed/);
    expect(() => assertEnvironment({ stage: 'ci', mode: 'test', host: 'sandbox' })).toThrow(/not_allowed/);
  });

  it('refuses unknown stages and modes, and flags that are not own properties', () => {
    for (const [stage, mode] of [['staging', 'live'], ['prod', 'LIVE'], ['constructor', 'live'], ['prod', '__proto__']]) {
      expect(reasonOf(() => assertEnvironment({ stage: stage as never, mode: mode as never, host: 'manual' }))[0]).toBe('unknown_environment');
    }
    const inherited = Object.create({ aruba_enabled: true }) as { aruba_enabled?: boolean };
    expect(reasonOf(() => assertEnvironment({ stage: 'prod', mode: 'live', host: PROD, flags: inherited }))[0]).toBe('flag_off');
    expect(reasonOf(() => assertEnvironment({ stage: 'prod', mode: 'live', host: PROD, flags: null as never }))[0]).toBe('flag_off');
  });

  it('classifies hosts by exact name over plain https only, and never echoes credentials', () => {
    expect(hostKind(`https://${ARUBA_HOSTS.production.auth.toUpperCase()}/x`)).toBe('aruba_production');
    for (const bad of [
      `http://${ARUBA_HOSTS.production.ws}/`, `https://${ARUBA_HOSTS.production.ws}:8443/`, 'https://ws.fatturazioneelettronica.aruba.it.evil.example/', 'https://example.com/', 'not a url',
      `https://user:secret@${ARUBA_HOSTS.production.ws}/`, `https:${ARUBA_HOSTS.production.ws}/`, `https://evil.example\\@${ARUBA_HOSTS.production.ws}/`, `https://${ARUBA_HOSTS.production.ws}/a b`,
      `https://${ARUBA_HOSTS.production.ws}.`, 'https://ws．fatturazioneelettronica．aruba．it/', 'https://xn--a.it/?token=secret', 'https://999.1.1.1/?token=secret',
    ]) {
      const [reason, message] = reasonOf(() => hostKind(bad));
      expect(reason, bad).toBe('unknown_host');
      expect(message).not.toContain('secret');
    }
  });

  it('checks an Aruba client\'s auth and ws endpoints together, each in its role', () => {
    const auth = `https://${ARUBA_HOSTS.demo.auth}/auth/signin`;
    expect(assertArubaEndpoints({ stage: 'ci', mode: 'live', auth, ws: DEMO })).toBe('aruba_demo');
    expect(reasonOf(() => assertArubaEndpoints({ stage: 'ci', mode: 'live', auth: DEMO, ws: auth }))[0]).toBe('not_allowed');
    expect(reasonOf(() => assertArubaEndpoints({ stage: 'prod', mode: 'live', auth: `https://${ARUBA_HOSTS.production.auth}/`, ws: DEMO, flags: { aruba_enabled: true } }))[0]).toBe('not_allowed');
    expect(reasonOf(() => assertArubaEndpoints({ stage: 'prod', mode: 'live', auth: `https://${ARUBA_HOSTS.production.auth}/`, ws: 'manual', flags: { aruba_enabled: true } }))[0]).toBe('not_allowed');
  });
});

describe('the contract', () => {
  it('keys a submit by invoice and attempt', () => {
    expect(idempotencyKey('inv_01J', 2)).toBe('inv_01J:2');
    expect(() => idempotencyKey('inv_01J', 0)).toThrow(RangeError);
  });

  it('allows a test_scenario in test mode only, and no dry run against Aruba production', () => {
    expect(() => assertSubmitOptions('test', 'sandbox', { test_scenario: { outcome: 'RC' } })).not.toThrow();
    expect(() => assertSubmitOptions('live', 'aruba_production', { test_scenario: { outcome: 'RC' } })).toThrow(SubmitOptionsError);
    expect(() => assertSubmitOptions('live', 'aruba_production', { dry_run: true })).toThrow(/dry_run\.not_allowed/);
    expect(() => assertSubmitOptions('live', 'aruba_demo', { dry_run: true })).not.toThrow();
    expect(looksLikeSandboxValue('NS00423') && looksLikeSandboxValue('00305001984') && !looksLikeSandboxValue('ABC1234')).toBe(true);
  });

  it('declares the sandbox latency allowance of both rule packs (FISC-10), in frozen capabilities', () => {
    expect(SANDBOX_CAPABILITIES.latency_allowance_days).toBe(0);
    expect(Object.isFrozen(SANDBOX_CAPABILITIES.limits) && Object.isFrozen(SANDBOX_CAPABILITIES.receive)).toBe(true);
    for (const date of ['2026-12-01', '2027-03-01'] as const) expect(() => assertLatencyAllowance(sandboxProvider, rulePackFor(date))).not.toThrow();
    expect(() => assertLatencyAllowance({ id: 'aruba', capabilities: SANDBOX_CAPABILITIES }, rulePackFor('2026-12-01'))).toThrow(/says 2/);
  });

  it('publishes the sandbox reference data up to date (npm run catalogue:gen -w @openfatture/providers)', () => {
    expect(readFileSync(CATALOGUE_FILE, 'utf8')).toBe(renderCatalogue());
    const reference = sandboxReference();
    expect(reference.magic_values.filter(entry => entry.field !== 'customer.delivery.recipient_code' || entry.value === 'UNKNOWN').map(entry => entry.sdi_codes)).toEqual([['00311'], ['00305'], ['00306', '00324']]);
    expect(reference.sdi_error_codes.find(entry => entry.code === '00423')).toMatchObject({ sandbox: { recipient_code: 'NS00423' }, checked_locally: true, summary: { en: expect.any(String) } });
    expect(reference.sdi_error_codes.find(entry => entry.code === '00305')).toMatchObject({ sandbox: { magic_value: { field: 'customer.vat_number', value: '00305001984' } }, checked_locally: true });
    expect(reference.sdi_error_codes.find(entry => entry.code === '00311')).toMatchObject({ checked_locally: false, hint: { it: expect.any(String), en: expect.any(String) } });
    expect(reference.precedence).toHaveLength(4);
  });
});
