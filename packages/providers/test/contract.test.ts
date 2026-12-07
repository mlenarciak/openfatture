import { rulePackFor } from '@openfatture/domain';
import { describe, expect, it } from 'vitest';
import { CATALOGUE_FILE, renderCatalogue } from '../scripts/gen-catalogue.js';
import { readFileSync } from 'node:fs';
import {
  allowedHosts, ARUBA_HOSTS, assertEnvironment, assertLatencyAllowance, EnvironmentMatrixError, hostKind, idempotencyKey, SANDBOX_CAPABILITIES, sandboxProvider, sandboxReference,
} from '../src/index.js';

const PROD = `https://${ARUBA_HOSTS.production.ws}/services/invoice/upload`;
const DEMO = `https://${ARUBA_HOSTS.demo.ws}/services/invoice/upload`;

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

  it('classifies hosts by exact name over https only', () => {
    expect(hostKind(`https://${ARUBA_HOSTS.production.auth.toUpperCase()}/x`)).toBe('aruba_production');
    for (const bad of [`http://${ARUBA_HOSTS.production.ws}/`, `https://${ARUBA_HOSTS.production.ws}:8443/`, 'https://ws.fatturazioneelettronica.aruba.it.evil.example/', 'https://example.com/', 'not a url']) {
      expect(() => hostKind(bad)).toThrow(EnvironmentMatrixError);
    }
  });
});

describe('the contract', () => {
  it('keys a submit by invoice and attempt', () => {
    expect(idempotencyKey('inv_01J', 2)).toBe('inv_01J:2');
    expect(() => idempotencyKey('inv_01J', 0)).toThrow(RangeError);
  });

  it('declares the sandbox latency allowance of both rule packs (FISC-10)', () => {
    expect(SANDBOX_CAPABILITIES.latency_allowance_days).toBe(0);
    for (const date of ['2026-12-01', '2027-03-01'] as const) expect(() => assertLatencyAllowance(sandboxProvider, rulePackFor(date))).not.toThrow();
    expect(() => assertLatencyAllowance({ id: 'aruba', capabilities: SANDBOX_CAPABILITIES }, rulePackFor('2026-12-01'))).toThrow(/2 days|says 2/);
  });

  it('publishes the sandbox reference data up to date (npm run catalogue:gen -w @openfatture/providers)', () => {
    expect(readFileSync(CATALOGUE_FILE, 'utf8')).toBe(renderCatalogue());
    const reference = sandboxReference();
    expect(reference.identifiers.map(entry => entry.sdi_code)).toEqual(['00305', '00306', '00311']);
    expect(reference.sdi_error_codes.map(entry => entry.code)).toContain('00423');
  });
});
