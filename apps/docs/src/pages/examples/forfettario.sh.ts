import type { APIRoute } from 'astro';
import script from '../../examples/forfettario.sh?raw';

export const GET: APIRoute = () => new Response(script, {
  headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': 'attachment; filename="forfettario.sh"' },
});
