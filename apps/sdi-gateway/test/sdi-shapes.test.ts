import { describe, expect, it } from 'vitest';
import { createGateway } from '../src/gateway.js';
import { OPERATIONS } from '../src/soap.js';
import { SOAP_NS, type Service } from '../src/types.js';
import { MemoryInbox, peer, peerPin } from './fixtures.js';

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
