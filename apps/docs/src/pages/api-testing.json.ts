import type { APIRoute } from 'astro';
import { operations, version, operationHref } from '../api-contract';

// A small, versioned subset of the generated YAML. Scope arrays alone are not authorization decisions.
export const GET: APIRoute = () => new Response(JSON.stringify({
  version,
  source: '/docs/openapi.v1.yaml',
  caveat: {
    en: 'The effect describes test mode only. Test writes can trigger real webhooks. Check the operation for permissions and activation gates.',
    it: 'L’effetto riguarda solo la modalità di test. Le scritture di prova possono attivare webhook reali. Controlla permessi e requisiti di attivazione nella singola operazione.',
  },
  operations: operations.map(entry => ({
    id: entry.id, method: entry.method, path: entry.path, security: entry.security,
    scopes: entry['x-openfatture-scopes'] ?? [],
    ...entry['x-openfatture-testing'],
    docs: { it: operationHref('it', entry), en: operationHref('en', entry) },
  })),
}, null, 2) + '\n', { headers: { 'Content-Type': 'application/json' } });
