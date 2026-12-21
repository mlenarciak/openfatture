import { createHash } from 'node:crypto';
import type { GatewayRequest, InboxStore, Service } from './types.js';

const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex');
export const transportFields = ['content-type', 'soapaction', 'content-encoding'] as const;
export type TransportField = typeof transportFields[number];
export type Arrival = {
  schemaVersion: 1;
  environment: 'prod';
  providerContext: string;
  service: Service;
  peerSha256: string;
  receivedAt: string;
  wireSha256: string;
  size: number;
  headers: Partial<Record<TransportField, string>>;
  duplicateHeader: boolean;
};

export function intakePrefix(context: string, service: Service): string {
  return `prod/${context}/intake/${service}/`;
}

/**
 * Called only after route, peer, framing and size checks. Commit the original wire bytes and the
 * minimal information needed to decode them *before* opening the SOAP envelope. These keys cannot
 * match a v2 manifest. They never come from the sender or designate a tenant.
 */
export async function captureArrival(
  store: InboxStore, providerContext: string, service: Service, peerSha256: string,
  receivedAt: string, request: GatewayRequest, headers: GatewayRequest['headers'], duplicateHeader: boolean,
) {
  const prefix = intakePrefix(providerContext, service);
  const wireSha256 = digest(request.body);
  const arrival: Arrival = {
    schemaVersion: 1, environment: 'prod', providerContext, service, peerSha256, receivedAt,
    wireSha256, size: request.body.length, duplicateHeader,
    // Preserve MIME framing and the dispatch action, never cookies, credentials, proxy headers or certificates.
    headers: Object.fromEntries(transportFields.filter(k => headers[k] !== undefined).map(k => [k, headers[k]])),
  };
  const data = Buffer.from(JSON.stringify(arrival));
  const id = digest(data);
  const suffix = receivedAt.slice(0, 10) + '/' + id + '.json';
  await store.putImmutable({ key: prefix + 'raw/' + wireSha256 + '.bin', data: request.body, contentType: 'application/octet-stream' });
  await store.putImmutable({ key: prefix + 'arrivals/' + suffix, data, contentType: 'application/json' });
  return {
    // The marker is the durable operator work item. Never enqueue it as a fiscal receipt.
    async hold(category: string) {
      const marker = Buffer.from(JSON.stringify({ schemaVersion: 1, arrivalSha256: id, category }));
      await store.putImmutable({ key: prefix + 'held/' + suffix, data: marker, contentType: 'application/json' });
    },
  };
}
