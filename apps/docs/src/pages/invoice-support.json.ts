import type { APIRoute } from 'astro';
import { support } from '../invoice-support';

export const GET: APIRoute = () => new Response(JSON.stringify(support, null, 2) + '\n',
  { headers: { 'Content-Type': 'application/json' } });
