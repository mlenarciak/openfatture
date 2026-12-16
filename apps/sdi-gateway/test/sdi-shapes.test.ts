import { describe, expect, it, vi } from 'vitest';
import { createGateway } from '../src/gateway.js';
import { OPERATIONS } from '../src/soap.js';
import { SOAP_NS, type Service } from '../src/types.js';
import { MemoryInbox, peer, peerPin, request, soap } from './fixtures.js';

/**
 * The calls SdI TEST makes for the mandatory interoperability tests (WSR01, WST01, WST02, WST04), framed the way SdI's
 * Axis2 stack frames MTOM (`MIMEBoundary_<hex>`, `<0.<hex>@apache.org>` root, `soapenv` prefix, an empty Header,
 * a single-quoted XML declaration) and named as SdI names its files. Every operation of the two WSDLs is exercised.
 */
const config = { providerContext: 'synthetic_test_channel', trustedPeerSha256: [peerPin] };
const hex = '9ccb9d5d06a8b5f9e3ab46d2ab5ca2a6ac8a5feaf80d1e7c';
const names: Record<string, string> = {
  RiceviFatture: 'IT00000000000_0abcd.xml', NotificaDecorrenzaTermini: 'IT00000000000_0abcd_DT_001.xml', RicevutaConsegna: 'IT00000000000_0abcd_RC_001.xml',
  NotificaMancataConsegna: 'IT00000000000_0abcd_MC_001.xml', NotificaScarto: 'IT00000000000_0abcd_NS_001.xml', NotificaEsito: 'IT00000000000_0abcd_NE_001.xml',
  AttestazioneTrasmissioneFattura: 'IT00000000000_0abcd_AT_001.xml',
};
const part = (id: string, type: string, body: Buffer | string) => Buffer.concat([Buffer.from(`--MIMEBoundary_${hex}\r\nContent-Type: ${type}\r\nContent-Transfer-Encoding: binary\r\nContent-ID: <${id}>\r\n\r\n`), Buffer.from(body), Buffer.from('\r\n')]);
const include = (id: string) => `<xop:Include xmlns:xop="http://www.w3.org/2004/08/xop/include" href="cid:${id}"/>`;

function axis2(service: Service, index: number, preamble = '') {
  const operation = OPERATIONS[service][index]!;
  const file = Buffer.from(`<synthetic operation="${operation.name}"/>`);
  const metadata = Buffer.from('<SyntheticMetadati/>');
  const fields = `<IdentificativoSdI>4157512</IdentificativoSdI><NomeFile>${names[operation.name]}</NomeFile><File>${include(`1.${hex}@apache.org`)}</File>`
    + (operation.metadata ? `<NomeFileMetadati>IT00000000000_0abcd_MT_001.xml</NomeFileMetadati><Metadati>${include(`2.${hex}@apache.org`)}</Metadati>` : '');
  const envelope = `<?xml version='1.0' encoding='UTF-8'?><soapenv:Envelope xmlns:soapenv="${SOAP_NS}"><soapenv:Header/><soapenv:Body><ns2:${operation.element} xmlns:ns2="${operation.namespace}">${fields}</ns2:${operation.element}></soapenv:Body></soapenv:Envelope>`;
  const body = Buffer.concat([
    Buffer.from(preamble), part(`0.${hex}@apache.org`, 'application/xop+xml; charset=UTF-8; type="text/xml"', envelope),
    part(`1.${hex}@apache.org`, 'application/octet-stream', file), ...(operation.metadata ? [part(`2.${hex}@apache.org`, 'application/octet-stream', metadata)] : []),
    Buffer.from(`--MIMEBoundary_${hex}--\r\n`),
  ]);
  const headers = { 'content-type': `multipart/related; boundary=MIMEBoundary_${hex}; type="application/xop+xml"; start="<0.${hex}@apache.org>"; start-info="text/xml"`, soapaction: `"${operation.action}"`, 'transfer-encoding': 'chunked' };
  return { operation, file, request: { method: 'POST', path: `/test/${service}`, headers, body, peer: { certificatePem: peer, verifiedByIngress: true } } };
}

describe('SdI TEST deliveries for the mandatory interoperability tests', () => {
  for (const service of Object.keys(OPERATIONS) as Service[]) OPERATIONS[service].forEach((operation, index) => {
    it(`stores and acknowledges ${service}/${operation.name} as SdI frames it`, async () => {
      const store = new MemoryInbox(); const { file, request } = axis2(service, index);
      const response = await createGateway(store, config)(request);
      expect(response.statusCode).toBe(operation.name === 'RiceviFatture' ? 200 : 202);
      if (operation.name === 'RiceviFatture') expect(response.body).toContain('<Esito>ER01</Esito>');
      const manifest = JSON.parse([...store.objects].find(([key]) => key.endsWith('/manifest.json'))![1].toString());
      expect(manifest).toMatchObject({ service, operation: operation.name, identificativoSdI: '4157512' });
      expect(manifest.attachments[0].name).toBe(names[operation.name]);
      expect([...store.objects.values()].some(bytes => bytes.equals(file))).toBe(true);
    });
  });
  it('accepts a CRLF preamble before the first MIME delimiter, and nothing else there', async () => {
    const store = new MemoryInbox(); const handle = createGateway(store, config);
    expect((await handle(axis2('TrasmissioneFatture', 0, '\r\n').request)).statusCode).toBe(202);
    for (const preamble of ['x\r\n', '\r\n\r\n\r\n', ' ']) expect((await handle(axis2('TrasmissioneFatture', 0, preamble).request)).statusCode).toBe(500);
  });
});

// Synthetic trace data only. The optional block has been seen on SdI NotificaScarto messages.
const trace = (id: string) => `<WSCorIDSOAPHeader xmlns="http://www.wilytech.com/" CorID="${id}"/>`;
function scarto(header: string) {
  const xml = soap('TrasmissioneFatture', 2).replace('<s:Body>', `<s:Header>${header}</s:Header><s:Body>`);
  return request('TrasmissioneFatture', 2, xml);
}

describe('SdI TEST tracing header', () => {
  it('acknowledges the same MTOM rejection once per delivery, independent of the correlation value', async () => {
    const store = new MemoryInbox();
    const handle = createGateway(store, config);
    const original = axis2('TrasmissioneFatture', 2).request;
    for (const id of ['', 'synthetic+trace/002==', 'a'.repeat(8192)]) {
      const body = Buffer.from(original.body.toString().replace('<soapenv:Header/>', `<soapenv:Header>${trace(id)}</soapenv:Header>`));
      const response = await handle({ ...original, body });
      expect(response.statusCode).toBe(202);
      expect(response.body).toBe('');
    }
    const manifests = [...store.objects].filter(([key]) => key.endsWith('/manifest.json'));
    expect(manifests).toHaveLength(1);
    expect(manifests[0]![1].toString()).not.toContain('synthetic+trace');
    expect([...store.objects.keys()].filter(key => key.includes('/raw/'))).toHaveLength(3);
  });
  it('accepts a prefix and an explicitly closed element on an inline notification', async () => {
    const header = '<w:WSCorIDSOAPHeader xmlns:w="http://www.wilytech.com/" CorID="A&amp;B"></w:WSCorIDSOAPHeader>';
    expect((await createGateway(new MemoryInbox(), config)(scarto(header))).statusCode).toBe(202);
  });
  it.each([
    ['unrecognized namespace', trace('test').replace('wilytech.com', 'example.invalid')],
    ['unrecognized block', trace('test').replace('WSCorIDSOAPHeader', 'Other')],
    ['multiple blocks', trace('test') + trace('second')],
    ['mandatory processing', trace('test').replace('/>', ' s:mustUnderstand="1"/>')],
    ['actor', trace('test').replace('/>', ' s:actor="urn:other"/>')],
    ['missing CorID', trace('test').replace(' CorID="test"', '')],
    ['nested content', trace('test').replace('/>', '><extra/></WSCorIDSOAPHeader>')],
    ['text content', trace('test').replace('/>', '>value</WSCorIDSOAPHeader>')],
    ['header text', 'value' + trace('test')],
    ['oversized CorID', trace('x'.repeat(8193))],
  ])('refuses %s without acknowledging or storing the notification', async (_, header) => {
    const store = new MemoryInbox();
    const result = await createGateway(store, config)(scarto(header));
    expect(result.statusCode).toBe(500);
    expect(result.body).toContain('soap:Client');
    expect(store.calls).toBe(0);
  });
  it('still requires the pinned peer and the normal operation and body checks', async () => {
    const store = new MemoryInbox();
    const handle = createGateway(store, config);
    const incoming = scarto(trace('test'));
    expect((await handle({ ...incoming, peer: undefined })).statusCode).toBe(403);
    expect((await handle({ ...incoming, headers: { ...incoming.headers, soapaction: 'wrong' } })).statusCode).toBe(500);
    const body = Buffer.from(incoming.body.toString().replace('notificaScarto', 'wrong'));
    expect((await handle({ ...incoming, body })).statusCode).toBe(500);
    expect(store.calls).toBe(0);
  });
  it('distinguishes format failures and storage failures without including trace, payload or exception data', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubEnv('SDI_PROXY_MODE', 'alb');
    try {
      const store = new MemoryInbox();
      const handle = createGateway(store, config);
      const valid = scarto(trace('sensitive'));
      expect((await handle(scarto(trace('sensitive') + trace('extra')))).statusCode).toBe(500);
      expect((await handle({ ...valid, headers: { ...valid.headers, soapaction: 'sensitive' } })).statusCode).toBe(500);
      store.failOnCall = 1;
      expect((await handle(valid)).statusCode).toBe(500);
      expect((await handle(valid)).statusCode).toBe(202);
      expect(warn.mock.calls).toEqual(['soap_header', 'soap_action', 'receipt_storage'].map(category =>
        [JSON.stringify({ event: 'sdi.test_fault', category })]));
    } finally {
      warn.mockRestore();
      vi.unstubAllEnvs();
    }
  });
});
