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

  it('keeps only the template of a well-formedness error, and no long or foreign names (round 3)', async () => {
    const at = (marker: string, tail: string) => golden.slice(0, golden.indexOf(marker)) + tail;
    const cases: [string, string][] = [
      [at('<Denominazione>', '<Denominazione><![CDATA[Mario Rossi SECRET IT60X0542811101000000123456'), 'A CDATA section is not finished'],
      [golden.replace('<Denominazione>', '<!-- Cliente SECRET -- nota --><Denominazione>'), 'A comment contains a double hyphen'],
      [golden.replace(/<Denominazione>[^<]*/, '<Denominazione>Fornitura per <Mario SECRET> Via Roma'), 'An attribute has no value'],
      [golden.replace(/<Denominazione>([^<]*)<\/Denominazione>/, '<SECRET:Denominazione>$1</SECRET:Denominazione>'), 'A namespace prefix is not defined'],
      [at('<Denominazione>', '<SECRETQ>'), 'Premature end of data in a tag'],
    ];
    for (const [xml, message] of cases) {
      const [result] = await validateXsdAll(xml, ['fatturapa-1.2.4']);
      expect(result!.issues).toEqual([expect.objectContaining({ code: '00200', reason: 'not_well_formed', message })]);
    }
    const long = `SECRET${'Q'.repeat(5000)}`;
    const apostrophe = golden.replace(/<Denominazione>([^<]*)<\/Denominazione>/, `<Denominazione xmlns="urn:a'SECRET">$1</Denominazione>`);
    for (const xml of [golden.replace(/<Denominazione>[^<]*<\/Denominazione>/, `<${long}>x</${long}>`), golden.replace(/xmlns:p="[^"]*"/, 'xmlns:p="urn:SECRET"'), apostrophe]) {
      const [result] = await validateXsdAll(xml, ['fatturapa-1.2.4']);
      expect(result!.valid).toBe(false);
      for (const issue of result!.issues) {
        expect(JSON.stringify(issue)).not.toMatch(/SECRET|QQQ/);
        expect((issue.path ?? '').length).toBeLessThanOrEqual(MAX_REDACTED_MESSAGE + 1);
      }
    }
  });

  it('keeps the schema\'s own text: the values of an enumeration (round 5)', async () => {
    const [result] = await validateXsdAll(golden.replace(/<TipoDocumento>TD\d\d<\/TipoDocumento>/, '<TipoDocumento>TD99</TipoDocumento>'), ['fatturapa-1.2.4']);
    expect(result!.issues[0]!.message).toMatch(/is not an element of the set \{'TD01', 'TD02'/);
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
