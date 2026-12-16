import { createHash, X509Certificate } from 'node:crypto';
import { parsePeerPins, peerPinActive, splitPeerPinList, summarizePeerPins, type PeerPinSummary } from './peer-pins.js';
import { acknowledgement, decodeSoap } from './soap.js';
import { GatewayError, MAX_WIRE_BYTES, SOAP_NS, type GatewayConfig, type GatewayRequest, type GatewayResponse, type InboxStore, type Service, type TrustedPeer } from './types.js';
const sha256 = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
const responseHeaders = { 'content-type': 'text/xml; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
// In the TEST receiver both a refused SOAP envelope and an unavailable inbox produce HTTP 500.
// Only report fixed categories. Never log the exception, trace value, headers, body, filenames or taxpayer data.
function faultCategory(error: GatewayError): string {
  if (error.fault === 'Server') return error.reason.startsWith('Durable receipt') ? 'receipt_storage' : 'request_stream';
  const reason = error.reason;
  if (reason.includes('HTTP header')) return 'http_header';
  if (reason.includes('SOAPAction')) return 'soap_action';
  if (/correlation header|SOAP header/.test(reason)) return 'soap_header';
  if (/content type|MIME|MTOM/.test(reason)) return 'mime';
  if (/base64|attachment|XOP|content ID/.test(reason)) return 'attachment';
  if (/XML|UTF-8/.test(reason)) return 'xml';
  if (reason.includes('attribute')) return 'soap_attribute';
  if (/namespace|WSDL|operation/.test(reason)) return 'soap_operation';
  if (/XSD|NomeFile|IdentificativoSdI|scalar/.test(reason)) return 'soap_field';
  return 'soap_envelope';
}
const escape = (value: string) => value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[character]!);
export function faultResponse(error: GatewayError): GatewayResponse {
  if ((error.status === 400 || error.status === 500) && process.env.SDI_PROXY_MODE === 'alb') {
    console.warn(JSON.stringify({ event: 'sdi.test_fault', category: faultCategory(error) }));
  }
  return { statusCode: error.status === 400 ? 500 : error.status, headers: responseHeaders, body: `<?xml version="1.0" encoding="UTF-8"?><soap:Envelope xmlns:soap="${SOAP_NS}"><soap:Body><soap:Fault><faultcode>soap:${error.fault}</faultcode><faultstring>${escape(error.reason)}</faultstring></soap:Fault></soap:Body></soap:Envelope>` };
}
export function configFromEnvironment(env: NodeJS.ProcessEnv): GatewayConfig {
  // Empty entries are kept, so a malformed list fails at boot (createPeerVerifier) instead of being silently shortened.
  return { providerContext: env.SDI_PROVIDER_CONTEXT ?? '', trustedPeerSha256: splitPeerPinList(env.SDI_TEST_PEER_SHA256 ?? '') };
}
export function createPeerVerifier(config: GatewayConfig, now: () => Date = () => new Date()) {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(config.providerContext)) throw new Error('SDI_PROVIDER_CONTEXT must be a fixed server-side identifier');
  // Up to four exact pins, each optionally bounded by @notAfter, so a rotation can overlap the old and new SdI TEST leaf.
  const pins = parsePeerPins(config.trustedPeerSha256, 'SDI_TEST_PEER_SHA256');
  return (peer?: TrustedPeer): string => {
    if (!pins.length) throw new GatewayError(503, 'Server', 'Test peer trust is not configured');
    if (!peer?.verifiedByIngress || !peer.certificatePem) throw new GatewayError(403, 'Client', 'A verified mutual TLS peer is required');
    if (!/^-----BEGIN CERTIFICATE-----[\r\n]+(?:[A-Za-z0-9+/=]+[\r\n]+)+-----END CERTIFICATE-----[\r\n]*$/.test(peer.certificatePem)) throw new GatewayError(403, 'Client', 'Exactly one PEM peer certificate is required');
    let certificate: X509Certificate;
    try { certificate = new X509Certificate(peer.certificatePem); } catch { throw new GatewayError(403, 'Client', 'Invalid mutual TLS peer'); }
    const fingerprint = sha256(certificate.raw); const time = now().getTime();
    const pin = pins.find(entry => entry.sha256 === fingerprint);
    if (!pin || !peerPinActive(pin, time) || time < Date.parse(certificate.validFrom) || time > Date.parse(certificate.validTo)) throw new GatewayError(403, 'Client', 'Mutual TLS peer is not authorized');
    return fingerprint;
  };
}
export interface PeerPinStatus extends PeerPinSummary { level: 'info' | 'warn' | 'error'; event: 'sdi.peer_pins'; message: string }
/**
 * The receiver's one boot log line about its pin list: entry positions and instants, never a fingerprint. A list whose
 * entries are all past their notAfter still boots (scaling to zero must stay deployable) but logs an error, so the 403s
 * it causes can be diagnosed while the health check stays green.
 */
export function peerPinStatus(config: GatewayConfig, now: Date = new Date()): PeerPinStatus {
  const summary = summarizePeerPins(parsePeerPins(config.trustedPeerSha256, 'SDI_TEST_PEER_SHA256'), now.getTime());
  const positions = summary.expiredEntries.join(', ');
  const expired = !summary.expiredEntries.length ? '' : summary.expiredEntries.length === 1
    ? `; entry ${positions} is past its notAfter and no longer authorizes its certificate`
    : `; entries ${positions} are past their notAfter and no longer authorize their certificates`;
  if (!summary.entries) return { level: 'error', event: 'sdi.peer_pins', message: 'SDI_TEST_PEER_SHA256 is not configured: every TEST delivery is refused with 503', ...summary };
  if (!summary.active) return { level: 'error', event: 'sdi.peer_pins', message: `SDI_TEST_PEER_SHA256 has no active entry: every TEST delivery is refused with 403${expired}`, ...summary };
  return { level: expired ? 'warn' : 'info', event: 'sdi.peer_pins', message: `SDI_TEST_PEER_SHA256: ${summary.active} of ${summary.entries} entries active${expired}`, ...summary };
}
/** Writes the boot status line: errors and warnings to stderr, the normal case to stdout. */
export function logPeerPinStatus(config: GatewayConfig, now: Date = new Date()): PeerPinStatus {
  const status = peerPinStatus(config, now);
  (status.level === 'info' ? console.log : console.error)(JSON.stringify(status));
  return status;
}
export function createGateway(store: InboxStore, config: GatewayConfig, now: () => Date = () => new Date()) {
  const verifyPeer = createPeerVerifier(config, now);
  return async (request: GatewayRequest): Promise<GatewayResponse> => {
    if (request.method === 'GET' && request.path === '/health') return { statusCode: 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }, body: JSON.stringify({ status: 'ok', mode: 'test-only' }) };
    try {
      const match = /^\/test\/(RicezioneFatture|TrasmissioneFatture)$/.exec(request.path);
      if (!match) throw new GatewayError(request.path.startsWith('/prod') ? 503 : 404, 'Client', 'Production and unconfigured endpoints are disabled');
      if (request.method !== 'POST') throw new GatewayError(405, 'Client', 'POST is required');
      verifyPeer(request.peer);
      if (request.body.length === 0 || request.body.length > MAX_WIRE_BYTES) throw new GatewayError(413, 'Client', 'SOAP payload exceeds the supported limit');
      const headers: Record<string, string | undefined> = {};
      for (const [name, value] of Object.entries(request.headers)) { const lower = name.toLowerCase(); if (Object.hasOwn(headers, lower)) throw new GatewayError(400, 'Client', 'Duplicate HTTP header'); headers[lower] = value; }
      if (headers['content-encoding'] && headers['content-encoding'].toLowerCase() !== 'identity') throw new GatewayError(415, 'Client', 'Compressed SOAP is unsupported');
      const receipt = decodeSoap(match[1] as Service, request.body, headers);
      const attachments = receipt.attachments.map(attachment => ({ role: attachment.role, name: attachment.name, sha256: sha256(attachment.data), size: attachment.data.length }));
      const identity = { service: receipt.service, operation: receipt.operation, identificativoSdI: BigInt(receipt.identificativoSdI).toString(), attachments };
      const digest = sha256(JSON.stringify(identity));
      const prefix = `test/${config.providerContext}/${receipt.service}/${receipt.operation}/${digest}`;
      // A retry can use different MIME boundaries: preserve each raw wire representation and deduplicate decoded content.
      await store.putImmutable({ key: `${prefix}/raw/${sha256(request.body)}.bin`, data: request.body, contentType: 'application/octet-stream' });
      for (let index = 0; index < receipt.attachments.length; index++) await store.putImmutable({ key: `${prefix}/attachments/${attachments[index]!.role}-${attachments[index]!.sha256}.bin`, data: receipt.attachments[index]!.data, contentType: 'application/octet-stream' });
      // The manifest is the completion marker and is never written until every input object is durable.
      await store.putImmutable({ key: `${prefix}/manifest.json`, data: Buffer.from(JSON.stringify({ schemaVersion: 1, environment: 'test', providerContext: config.providerContext, ...identity, fiscalValidation: 'not-performed', applicationProcessing: 'quarantined' })), contentType: 'application/json' });
      const ack = acknowledgement(receipt);
      return { ...ack, headers: responseHeaders };
    } catch (error) {
      if (error instanceof GatewayError) return faultResponse(error);
      // Do not expose XML, certificates, S3 identifiers, or internal error details to the peer.
      return faultResponse(new GatewayError(500, 'Server', 'Durable receipt could not be completed; retry the request'));
    }
  };
}
