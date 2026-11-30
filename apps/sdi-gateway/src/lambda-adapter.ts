import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { faultResponse } from './gateway.js';
import { strictBase64 } from './mime.js';
import { GatewayError, MAX_WIRE_BYTES, type GatewayRequest, type GatewayResponse } from './types.js';
export function lambdaAdapter(gateway: (request: GatewayRequest) => Promise<GatewayResponse>) {
  return async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> => {
    try {
      const body = event.body ? event.isBase64Encoded ? strictBase64(event.body, MAX_WIRE_BYTES, false) : Buffer.from(event.body, 'utf8') : Buffer.alloc(0);
      const certificatePem = event.requestContext.authentication?.clientCert?.clientCertPem;
      return await gateway({ method: event.requestContext.http.method, path: event.rawPath, headers: event.headers, body, peer: certificatePem ? { certificatePem, verifiedByIngress: true } : undefined });
    } catch (error) { return faultResponse(error instanceof GatewayError ? error : new GatewayError(500, 'Server', 'Receipt could not be completed; retry later')); }
  };
}
