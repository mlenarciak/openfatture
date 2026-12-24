import type { APIRoute } from 'astro';
import { manifest } from '../api-changes';

export const GET: APIRoute = () => new Response(JSON.stringify(manifest, null, 2) + '\n', {
  headers: { 'Content-Type': 'application/json' },
});
