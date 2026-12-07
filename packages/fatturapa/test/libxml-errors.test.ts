import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as internals from 'libxml2-wasm/lib/libxml2.mjs';
import { MAX_COLLECTED_ERRORS } from '../src/libxml.js';
import { MAX_FORMAT_ERRORS, MAX_REDACTED_MESSAGE, redactXsdMessage, validateXsdAll } from '../src/validate-xsd.js';

const golden = readFileSync(new URL('./fixtures/golden/srl-22.xml', import.meta.url), 'utf8');
/** The golden file with `count` copies of `element` before the first Causale's parent closes. */
const withSiblings = (element: string, count: number) => golden.replace('</DatiGeneraliDocumento>', `${element.repeat(count)}</DatiGeneraliDocumento>`);

describe('libxml2 error collection (SEC-04)', () => {
  it('keeps the internals the bounded collector replaces (libxml2-wasm is pinned; an upgrade must keep them)', () => {
    expect(typeof internals.error.errorCollector).toBe('number');
    expect(typeof internals.error.storage.get).toBe('function');
    for (const read of ['message', 'level', 'file', 'line', 'col', 'node'] as const) expect(typeof internals.XmlErrorStruct[read]).toBe('function');
    expect(MAX_COLLECTED_ERRORS).toBeGreaterThan(MAX_FORMAT_ERRORS);
  });

  it('validates a file of 80,000 failing siblings in about the time of a valid one, and still reports 00201', async () => {
    const hostile = withSiblings('<Causale></Causale>', 80_000);
    const started = performance.now();
    const [result] = await validateXsdAll(hostile, ['fatturapa-1.2.4']);
    const elapsed = performance.now() - started;
    expect(result!.valid).toBe(false);
    expect(result!.issues).toHaveLength(MAX_FORMAT_ERRORS + 1);
    expect(result!.issues.at(-1)).toMatchObject({ code: '00201' });
    expect(result!.issues[0]).toMatchObject({ code: '00200', path: expect.stringContaining('/Causale') });
    // The stock collector took 30 s and more here (O(n²) XPaths); bounded, it is well under a second.
    expect(elapsed).toBeLessThan(5_000);
  }, 60_000);
});

describe('redactXsdMessage', () => {
  it('drops a value libxml2 cut at 64,000 bytes, closing quote and all, and caps the message', async () => {
    const secret = `MARIO-ROSSI-SECRET-${'Z'.repeat(70_000)}`;
    const [result] = await validateXsdAll(golden.replace(/<Denominazione>[^<]*<\/Denominazione>/, `<Denominazione>${secret}</Denominazione>`), ['fatturapa-1.2.4']);
    expect(result!.valid).toBe(false);
    for (const issue of result!.issues) {
      expect(issue.message).not.toContain('SECRET');
      expect(issue.message.length).toBeLessThanOrEqual(MAX_REDACTED_MESSAGE + 1);
    }
    expect(redactXsdMessage(`Element 'Denominazione': [facet 'maxLength'] The value '${secret.slice(0, 500)}`)).toBe("Element 'Denominazione': [facet 'maxLength'] The value (removed)");
    expect(redactXsdMessage(`Element 'Data': '${secret.slice(0, 500)}`)).toBe("Element 'Data': the value (removed)");
  });

  it('drops document text from xsi:type and parser messages too (round 2)', async () => {
    const withType = golden.replace(/<Denominazione>/, '<Denominazione xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="MARIO-ROSSI-SECRET">');
    const entity = golden.replace(/<Denominazione>[^<]*<\/Denominazione>/, `<Denominazione>Mario &RossiSECRET${'Q'.repeat(30_000)}; Srl</Denominazione>`);
    for (const xml of [withType, entity]) {
      const [result] = await validateXsdAll(xml, ['fatturapa-1.2.4']);
      expect(result!.valid).toBe(false);
      for (const issue of result!.issues) {
        expect(issue.message).not.toMatch(/SECRET|QQQ/);
        expect(issue.message.length).toBeLessThanOrEqual(MAX_REDACTED_MESSAGE + 1);
      }
    }
  });
});
