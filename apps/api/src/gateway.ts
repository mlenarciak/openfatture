/**
 * The parts of an API Gateway proxy event that name the route API Gateway matched: a REST API event (payload 1.0,
 * `resource` and `path`, the public `/v1` API) or an HTTP API event (payload 2.0, `routeKey` and `rawPath`, the
 * legacy `/api`). @fastify/aws-lambda exposes it as `request.awsLambda.event`.
 */
export interface GatewayEvent {
  resource?: string;
  path?: string;
  routeKey?: string;
  rawPath?: string;
  requestContext?: { stage?: string };
}

/** `/v1/{proxy+}` → `^/v1/.+$`, `/health` → `^/health$`. */
function routePattern(template: string): RegExp {
  const source = template.split(/(\{[^}]+\})/).map(part => {
    if (part.startsWith('{')) return part.endsWith('+}') ? '.+' : '[^/]+';
    return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }).join('');
  return new RegExp(`^${source}$`);
}

/**
 * True when Fastify would serve another route than the one API Gateway matched. light-my-request parses the event
 * path as a WHATWG URL, which resolves `.`, `..`, `%2e` and `\` segments: `/v1/%2e%2e/api/companies` matches
 * `ANY /v1/{proxy+}` at the gateway, but would reach the legacy `/api/companies` route in Fastify, outside the HTTP
 * API authorizer; `/api/%2e%2e/v1/me` would reach `/v1` without the WAF. So the path Fastify routes must be the path
 * the gateway saw (the adapter only strips a leading stage), and it must still match the gateway route.
 */
export function crossesGatewayRoute(event: GatewayEvent, url: string): boolean {
  const path = url.split('?')[0] ?? '';
  const raw = event.path ?? event.rawPath;
  const stage = event.requestContext?.stage;
  if (typeof raw !== 'string' || (raw !== path && !(stage && raw === `/${stage}${path}`))) return true;
  const template = event.resource ?? event.routeKey?.split(' ')[1];
  return template !== undefined && !routePattern(template).test(path);
}
