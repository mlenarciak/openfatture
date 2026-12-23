import type { APIRoute } from 'astro';
import script from '@openfatture/domain/statement-close?raw';

export const GET: APIRoute = () => new Response(script, {
  headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': 'attachment; filename="statement-close.mts"' },
});
