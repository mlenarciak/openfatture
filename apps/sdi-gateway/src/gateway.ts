import { createHash, X509Certificate } from 'node:crypto';
import { parsePeerPins, peerPinActive, splitPeerPinList, summarizePeerPins, type PeerPinSummary } from './peer-pins.js';
import { acknowledgement, decodeSoap } from './soap.js';
import { captureArrival, type Arrival } from './intake.js';
import {
  GatewayError, MAX_WIRE_BYTES, SOAP_NS, type GatewayConfig, type GatewayRequest, type GatewayResponse,
  type ImmutableObject, type InboxStore, type Receipt, type ScheduleReceipt, type Service, type TrustedPeer,
} from './types.js';
const sha256 = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
const responseHeaders = { 'content-type': 'text/xml; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
// Both held arrivals and failed writes must wake the existing ingress alarm.
// Only report fixed categories. Never log the exception, trace value, headers, body, filenames or taxpayer data.
export function faultCategory(error: GatewayError): string {
  if (error.fault === 'Server') return error.reason.startsWith('Durable receipt') ? 'receipt_storage' : 'request_stream';
  const reason = error.reason;
  if (reason.includes('HTTP header')) return 'http_header';
  if (reason === 'Compressed SOAP is unsupported') return 'content_encoding';
  if (reason.includes('SOAPAction')) return 'soap_action';
  if (reason === 'Unsupported SOAP header requirement') return 'soap_header_requirement';
  if (reason === 'Invalid SOAP header namespace') return 'soap_header_namespace';
  if (reason === 'Unsupported SOAP header attribute') return 'soap_header_attribute';
  if (reason === 'Invalid SOAP header structure') return 'soap_header_structure';
  if (reason === 'SOAP header exceeds limit') return 'soap_header_limit';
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
    console.warn(JSON.stringify({ event: process.env.SDI_ENVIRONMENT === 'prod' ? 'sdi.prod_fault' : 'sdi.test_fault', category: faultCategory(error) }));
  }
  return soapFault(error);
}
function soapFault(error: GatewayError): GatewayResponse {
  return { statusCode: error.status === 400 ? 500 : error.status, headers: responseHeaders, body: `<?xml version="1.0" encoding="UTF-8"?><soap:Envelope xmlns:soap="${SOAP_NS}"><soap:Body><soap:Fault><faultcode>soap:${error.fault}</faultcode><faultstring>${escape(error.reason)}</faultstring></soap:Fault></soap:Body></soap:Envelope>` };
}
export function configFromEnvironment(env: NodeJS.ProcessEnv): GatewayConfig {
  if (env.SDI_ENVIRONMENT === 'prod') {
    if (env.SDI_PROXY_MODE !== 'alb' || env.SDI_TEST_PEER_SHA256 !== undefined) throw new Error('Production requires an isolated, verified ALB listener');
    const trustedPeerSha256 = splitPeerPinList(env.SDI_PROD_PEER_SHA256 ?? '');
    if (!trustedPeerSha256.length) throw new Error('Missing production SdI peer');
    return { environment: 'prod', providerContext: env.SDI_PROVIDER_CONTEXT ?? '', trustedPeerSha256 };
  }
  if ((env.SDI_ENVIRONMENT ?? 'test') !== 'test' || env.SDI_PROD_PEER_SHA256 !== undefined) throw new Error('Invalid SdI environment');
  // Empty entries are kept, so a malformed list fails at boot (createPeerVerifier) instead of being silently shortened.
  return { providerContext: env.SDI_PROVIDER_CONTEXT ?? '', trustedPeerSha256: splitPeerPinList(env.SDI_TEST_PEER_SHA256 ?? '') };
}
export function createPeerVerifier(config: GatewayConfig, now: () => Date = () => new Date()) {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(config.providerContext)) throw new Error('SDI_PROVIDER_CONTEXT must be a fixed server-side identifier');
  // Up to four exact pins, each optionally bounded by @notAfter, so a rotation can overlap the old and new SdI TEST leaf.
  const pins = parsePeerPins(config.trustedPeerSha256, config.environment === 'prod' ? 'SDI_PROD_PEER_SHA256' : 'SDI_TEST_PEER_SHA256');
  return (peer?: TrustedPeer): string => {
    if (!pins.length) throw new GatewayError(503, 'Server', 'Peer trust is not configured');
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
  if (config.environment === 'prod') {
    const summary = summarizePeerPins(parsePeerPins(config.trustedPeerSha256, 'SDI_PROD_PEER_SHA256'), now.getTime());
    return { level: !summary.active ? 'error' : summary.expiredEntries.length ? 'warn' : 'info', event: 'sdi.peer_pins',
      message: `SDI_PROD_PEER_SHA256: ${summary.active} of ${summary.entries} entries active`, ...summary };
  }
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
/** Shared with the read-only inspector. Replaying a decoder must never relax the transport checks. */
export function decodeTransport(service: Service, body: Buffer, headers: GatewayRequest['headers'], duplicateHeader: boolean, environment: 'prod' | 'test' = 'test') {
  if (duplicateHeader) throw new GatewayError(400, 'Client', 'Duplicate HTTP header');
  if (headers['content-encoding'] && headers['content-encoding'].toLowerCase() !== 'identity') throw new GatewayError(415, 'Client', 'Compressed SOAP is unsupported');
  return decodeSoap(service, body, headers, environment);
}

type Provenance = Pick<Arrival, 'environment' | 'providerContext' | 'peerSha256' | 'receivedAt'>
  | { environment: 'test'; providerContext: string };

/** One canonical representation for live intake and reviewed recovery. No storage or queue access. */
export function receiptObjects(receipt: Receipt, source: Provenance) {
  const { providerContext } = source;
  const attachments = receipt.attachments.map(({ role, name, data }) => ({ role, name, sha256: sha256(data), size: data.length }));
  const identity = { service: receipt.service, operation: receipt.operation, identificativoSdI: BigInt(receipt.identificativoSdI).toString(), attachments };
  const digest = sha256(JSON.stringify(identity));
  const prefix = `${source.environment}/${providerContext}/${receipt.service}/${receipt.operation}/${digest}`;
  const parts: ImmutableObject[] = attachments.map(({ role, sha256: hash }, i) => ({
    key: `${prefix}/attachments/${role}-${hash}.bin`, data: receipt.attachments[i]!.data, contentType: 'application/octet-stream',
  }));
  const record = source.environment === 'prod'
    ? { schemaVersion: 2, environment: 'prod', providerContext, ...identity, peerSha256: source.peerSha256, receivedAt: source.receivedAt }
    : { schemaVersion: 1, environment: 'test', providerContext, ...identity, fiscalValidation: 'not-performed', applicationProcessing: 'quarantined' };
  const manifest: ImmutableObject = { key: `${prefix}/manifest.json`, data: Buffer.from(JSON.stringify(record)), contentType: 'application/json' };
  return { prefix, parts, manifest };
}

export function createGateway(store: InboxStore, config: GatewayConfig, now: () => Date = () => new Date(), schedule?: ScheduleReceipt) {
  const prod = config.environment === 'prod';
  if (prod && (!schedule || !config.trustedPeerSha256.length)) throw new Error('Production needs an authenticated caller and a durable receipt queue');
  if (!prod && schedule) throw new Error('TEST must never enqueue production receipts');
  const route = prod ? /^\/prod\/(RicezioneFatture|TrasmissioneFatture)$/ : /^\/test\/(RicezioneFatture|TrasmissioneFatture)$/;
  const verifyPeer = createPeerVerifier(config, now);
  return async (request: GatewayRequest): Promise<GatewayResponse> => {
    if (request.method === 'GET' && request.path === '/health') {
      const healthy = !prod || peerPinStatus(config, now()).active > 0;
      return { statusCode: healthy ? 200 : 503, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }, body: JSON.stringify({ status: healthy ? 'ok' : 'unavailable', mode: prod ? 'production' : 'test-only' }) };
    }
    try {
      const match = route.exec(request.path);
      if (!match) throw new GatewayError(request.path.startsWith('/prod') ? 503 : 404, 'Client', 'Production and unconfigured endpoints are disabled');
      if (request.method !== 'POST') throw new GatewayError(405, 'Client', 'POST is required');
      const peer = verifyPeer(request.peer);
      if (request.body.length === 0 || request.body.length > MAX_WIRE_BYTES) throw new GatewayError(413, 'Client', 'SOAP payload exceeds the supported limit');
      const service = match[1] as Service;
      const receivedAt = now().toISOString();
      const headers: Record<string, string | undefined> = Object.create(null);
      let duplicateHeader = request.duplicateHeader === true;
      for (const [name, value] of Object.entries(request.headers)) {
        const lower = name.toLowerCase();
        if (Object.hasOwn(headers, lower)) duplicateHeader = true;
        else headers[lower] = value;
      }
      const capture = prod
        ? await captureArrival(store, config.providerContext, service, peer, receivedAt, request, headers, duplicateHeader)
        : undefined;
      let receipt;
      try {
        receipt = decodeTransport(service, request.body, headers, duplicateHeader, config.environment);
      } catch (error) {
        if (!capture) throw error;
        const category = error instanceof GatewayError ? faultCategory(error) : 'decoder';
        await capture.hold(category);
        const oneWay = service === 'TrasmissioneFatture';
        // HTTP 202 takes custody of one-way notices only. No SOAP success, manifest, queue message
        // or invoice state follows from this path. Never synthesize ER01 for an unreadable invoice.
        console.warn(JSON.stringify({ event: 'sdi.prod_fault', category, disposition: oneWay ? 'held' : 'held_retry' }));
        if (oneWay) return { statusCode: 202, headers: responseHeaders, body: '' };
        return soapFault(error instanceof GatewayError ? error : new GatewayError(500, 'Server', 'Invalid SOAP request'));
      }
      const { prefix, parts, manifest } = receiptObjects(receipt, prod
        ? { environment: 'prod', providerContext: config.providerContext, peerSha256: peer, receivedAt }
        : { environment: 'test', providerContext: config.providerContext });
      // A retry can use different MIME boundaries: preserve each raw wire representation and deduplicate decoded content.
      if (!capture) await store.putImmutable({ key: `${prefix}/raw/${sha256(request.body)}.bin`, data: request.body, contentType: 'application/octet-stream' });
      for (const part of parts) await store.putImmutable(part);
      // The manifest is the completion marker and is never written until every input object is durable.
      await store.putImmutable(manifest);
      // Requeue even on an immutable-object replay. The first upload could have succeeded just before a crash.
      // The consumer checks the stored manifest and commits the business outcome at most once.
      if (schedule) await schedule(manifest.key);
      const ack = acknowledgement(receipt);
      return { ...ack, headers: responseHeaders };
    } catch (error) {
      if (error instanceof GatewayError) return faultResponse(error);
      // Do not expose XML, certificates, S3 identifiers, or internal error details to the peer.
      return faultResponse(new GatewayError(500, 'Server', 'Durable receipt could not be completed; retry the request'));
    }
  };
}
