import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createGateway } from '../src/gateway.js';
import { OPERATIONS } from '../src/soap.js';
import { SOAP_NS, TRANSMIT_NS } from '../src/types.js';
import { file, MemoryInbox, name, nextPeer, nextPeerPin, peerPin, request, soap } from './fixtures.js';

const config = { environment: 'prod' as const, providerContext: 'operator', trustedPeerSha256: [nextPeerPin] };
const clock = () => new Date('2027-01-02T03:04:05Z');
const verified = { verifiedByIngress: true, certificatePem: nextPeer };
const trace = '<WSCorIDSOAPHeader xmlns="http://www.wilytech.com/" CorID="private-trace"/>';
const apm = '<WSCorIDSOAPHeader xmlns="http://www.ca.com/apm" CorID="private-apm"/>';
const extension = '<t:Trace xmlns:t="urn:trace" token="private-token" s:mustUnderstand="0">private-data</t:Trace>';
function notification(header: string, index = 0, mtom = false) {
  const service = 'TrasmissioneFatture';
  const fields = mtom
    ? '<IdentificativoSdI>123456789012</IdentificativoSdI><NomeFile>' + name + '</NomeFile><File>'
      + '<xop:Include xmlns:xop="http://www.w3.org/2004/08/xop/include" href="cid:file@test"/></File>'
    : undefined;
  const xml = soap(service, index, fields ? { fields } : {}).replace('<s:Body>', '<s:Header>' + header + '</s:Header><s:Body>');
  const input = { ...request(service, index, xml), path: '/prod/' + service, peer: verified };
  if (mtom) {
    input.headers['content-type'] = 'multipart/related; boundary="test-parts"; type="application/xop+xml"; start="<root@test>"; start-info="text/xml"';
    input.body = Buffer.concat([
      Buffer.from('--test-parts\r\nContent-Type: application/xop+xml; charset=UTF-8; type="text/xml"\r\nContent-ID: <root@test>\r\n\r\n'),
      input.body,
      Buffer.from('\r\n--test-parts\r\nContent-Type: application/octet-stream\r\nContent-Transfer-Encoding: binary\r\nContent-ID: <file@test>\r\n\r\n'),
      file, Buffer.from('\r\n--test-parts--\r\n'),
    ]);
  }
  return input;
}

describe('optional metadata on authenticated production notifications', () => {
  it.each(OPERATIONS.TrasmissioneFatture.map((op, index) => [op.name, index] as const))(
    'keeps one %s manifest across inline and MTOM retries with different traces', async (operation, index) => {
      const store = new MemoryInbox(), keys: string[] = [];
      const handle = createGateway(store, config, clock, async key => {
        expect(store.objects.has(key)).toBe(true);
        keys.push(key);
        if (keys.length === 1) throw new Error('queue temporarily unavailable');
      });
      const plain = notification('', index);
      expect((await handle(plain)).statusCode).toBe(500);
      const alternate = trace.replace('/>', ' xmlns:env="' + SOAP_NS + '" env:mustUnderstand="0"/>');
      for (const delivery of [notification(extension + trace, index, true), notification(trace + alternate, index),
        notification(apm, index), notification(apm.replace('/>', ' s:mustUnderstand="0"/>'), index, true)]) {
        const response = await handle(delivery);
        expect(response).toMatchObject({ statusCode: 202, body: '' });
        expect([...store.objects.values()].some(value => value.equals(delivery.body))).toBe(true);
      }
      expect(keys).toHaveLength(5);
      expect(new Set(keys).size).toBe(1);
      expect([...store.objects.keys()].filter(key => key.includes('/raw/'))).toHaveLength(5);
      expect([...store.objects.keys()].some(key => key.includes('/held/'))).toBe(false);
      const manifest = store.objects.get(keys[0]!)!.toString();
      expect(manifest).not.toContain('private-');
      expect(JSON.parse(manifest)).toMatchObject({ environment: 'prod', providerContext: 'operator', operation, peerSha256: nextPeerPin,
        identificativoSdI: '123456789012', attachments: [{ name, role: 'file', size: file.length }] });
      expect([...store.objects.values()].some(value => value.equals(file))).toBe(true);
    },
  );

  it('accepts a single CA APM trace on a first production receipt only after peer checks', async () => {
    const store = new MemoryInbox(), enqueue = vi.fn();
    const handle = createGateway(store, config, clock, enqueue);
    const input = notification(apm);
    expect((await handle({ ...input, peer: request().peer })).statusCode).toBe(403);
    const test = createGateway(store, { providerContext: 'test', trustedPeerSha256: [peerPin] }, clock);
    expect((await test(request('TrasmissioneFatture', 0, input.body.toString()))).statusCode).toBe(500);
    expect(store.calls).toBe(0);
    const inbound = request('RicezioneFatture', 0, soap().replace('<s:Body>', '<s:Header>' + apm + '</s:Header><s:Body>'));
    expect((await handle({ ...inbound, path: '/prod/RicezioneFatture', peer: verified })).statusCode).toBe(500);
    expect(enqueue).not.toHaveBeenCalled();
    expect((await handle(input)).statusCode).toBe(202);
    expect(enqueue).toHaveBeenCalledTimes(1);
    const hash = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
    const identity = {
      service: 'TrasmissioneFatture', operation: 'RicevutaConsegna', identificativoSdI: '123456789012',
      attachments: [{ role: 'file', name, sha256: hash(file), size: file.length }],
    };
    const prefix = 'prod/operator/TrasmissioneFatture/RicevutaConsegna/' + hash(JSON.stringify(identity));
    const key = prefix + '/manifest.json';
    expect(enqueue).toHaveBeenCalledWith(key);
    expect(store.objects.get(prefix + '/attachments/file-' + hash(file) + '.bin')).toEqual(file);
    expect([...store.objects.entries()].filter(([k, bytes]) => !k.includes('/raw/') && bytes.includes('private-apm'))).toHaveLength(0);
    expect(store.objects.get(key)!.toString()).toBe(JSON.stringify({
      schemaVersion: 2, environment: 'prod', providerContext: 'operator', ...identity, peerSha256: nextPeerPin, receivedAt: clock().toISOString(),
    }));
  });

  it('keeps strict parsing and isolates malformed notices from incoming invoices, TEST and untrusted peers', async () => {
    const store = new MemoryInbox(), enqueue = vi.fn();
    const handle = createGateway(store, config, clock, enqueue);
    const input = notification(extension);
    const test = createGateway(store, { providerContext: 'test', trustedPeerSha256: [peerPin] }, clock);
    expect((await test(request('TrasmissioneFatture', 0, input.body.toString()))).statusCode).toBe(500);
    expect((await handle({ ...input, peer: request().peer })).statusCode).toBe(403);
    expect(store.calls).toBe(0);
    const inbound = request('RicezioneFatture', 0, soap().replace('<s:Body>', '<s:Header>' + extension + '</s:Header><s:Body>'));
    expect((await handle({ ...inbound, path: '/prod/RicezioneFatture', peer: verified })).statusCode).toBe(500);
    expect((await handle({ ...input, headers: notification('', 1).headers })).statusCode).toBe(202);
    for (const [before, after] of [['123456789012', 'invalid'], ['<File>', '<File>!'], ['<File>', '<extra/><File>']] as const) {
      expect((await handle({ ...input, body: Buffer.from(input.body.toString().replace(before, after)) })).statusCode).toBe(202);
    }
    const parts = notification(extension, 1, true);
    expect((await handle({ ...parts, body: Buffer.from(parts.body.toString().replace('cid:file@test', 'cid:absent')) })).statusCode).toBe(202);
    expect([...store.objects.keys()].filter(k => k.includes('/held/'))).toHaveLength(6);
    expect([...store.objects.keys()].every(k => k.startsWith('prod/operator/intake/'))).toBe(true);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it.each([
    ['mandatory', '<T xmlns="urn:t" s:mustUnderstand="1"/>'],
    ['second mandatory entry', trace + '<T xmlns="urn:t" s:mustUnderstand="1"/>'],
    ['wrong value', '<T xmlns="urn:t" s:mustUnderstand="false"/>'],
    ['unqualified flag', '<T xmlns="urn:t" mustUnderstand="0"/>'],
    ['unbound flag', '<T xmlns="urn:t" a:mustUnderstand="0"/>'],
    ['rebound prefix', '<T xmlns="urn:t" xmlns:s="urn:other" s:mustUnderstand="0"/>'],
    ['alias collision', '<T xmlns="urn:t" xmlns:e="' + SOAP_NS + '" s:mustUnderstand="0" e:mustUnderstand="0"/>'],
    ['actor', '<T xmlns="urn:t" s:actor="urn:other"/>'],
    ['attribute routing', '<T xmlns="urn:t" href="cid:file@test"/>'],
    ['unqualified', '<Trace/>'],
    ['spoofed trace', trace.replace('www.wilytech.com', 'other.invalid')],
    ['nearby APM namespace', apm.replace('/apm', '/apm/')],
    ['other APM block', apm.replace('WSCorIDSOAPHeader', 'Trace')],
    ['missing APM correlation', apm.replace(' CorID="private-apm"', '')],
    ['extra APM attribute', apm.replace('/>', ' data="x"/>')],
    ['mandatory APM', apm.replace('/>', ' s:mustUnderstand="1"/>')],
    ['APM actor', apm.replace('/>', ' s:actor="urn:proxy"/>')],
    ['APM nested content', apm.replace('/>', '><s:Body/></WSCorIDSOAPHeader>')],
    ['APM text', apm.replace('/>', '>trace</WSCorIDSOAPHeader>')],
    ['oversized APM correlation', apm.replace('private-apm', 'è'.repeat(4097))],
    ['extra trace attributes', trace.replace('/>', ' extra="x"/>')],
    ['nested', '<T xmlns="urn:t"><s:Body/></T>'],
    ['body', '<s:Body/>'],
    ['operation', '<t:ricevutaConsegna xmlns:t="urn:t"/>'],
    ['WSDL namespace', '<t:Trace xmlns:t="' + TRANSMIT_NS + '"/>'],
    ['security', '<wsse:Security xmlns:wsse="urn:t"/>'],
    ['signature', '<Sig xmlns="http://www.w3.org/2000/09/xmldsig#"/>'],
    ['addressing', '<MessageID xmlns="http://www.w3.org/2005/08/addressing"/>'],
    ['XOP', '<Include xmlns="http://www.w3.org/2004/08/xop/include" href="cid:x"/>'],
    ['bare text', 'private-data'],
    ['oversized namespace', '<Trace xmlns="urn:' + 'a'.repeat(1021) + '"/>'],
    ['oversized attribute', trace.replace('private-trace', 'a'.repeat(8193))],
    ['oversized text', extension.replace('private-data', 'è'.repeat(4097))],
    ['aggregate', trace.replace('private-trace', 'a'.repeat(8192)).repeat(4)],
    ['attributes', '<T xmlns="urn:t" a="1" b="2" c="3" d="4" e="5" f="6" g="7" h="8" i="9"/>'],
    ['too many', extension.repeat(9)],
  ])('holds %s without processing the message', async (_, block) => {
    const store = new MemoryInbox(), enqueue = vi.fn();
    const input = notification(block);
    const response = await createGateway(store, config, clock, enqueue)(input);
    expect(response).toMatchObject({ statusCode: 202, body: '' });
    expect(store.objects.size).toBe(3);
    expect([...store.objects.keys()].every(k => k.startsWith('prod/operator/intake/TrasmissioneFatture/'))).toBe(true);
    expect([...store.objects.keys()].some(k => k.includes('/held/'))).toBe(true);
    expect([...store.objects.values()].some(value => value.equals(input.body))).toBe(true);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('logs only bounded categories without metadata, header names or values', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubEnv('SDI_PROXY_MODE', 'alb');
    vi.stubEnv('SDI_ENVIRONMENT', 'prod');
    try {
      const handle = createGateway(new MemoryInbox(), config, clock, vi.fn());
      for (const block of [extension.replace('"0"', '"1"'), '<private-name/>', extension.replace('token=', 'actor='),
        '<private-name xmlns="urn:t"><private-data/></private-name>', extension.repeat(9)]) {
        expect((await handle(notification(block))).statusCode).toBe(202);
      }
      expect((await handle(notification(extension))).statusCode).toBe(202);
      expect(warn.mock.calls).toEqual(['requirement', 'namespace', 'attribute', 'structure', 'limit'].map(suffix =>
        [JSON.stringify({ event: 'sdi.prod_fault', category: 'soap_header_' + suffix, disposition: 'held' })]));
    } finally {
      warn.mockRestore();
      vi.unstubAllEnvs();
    }
  });
});
