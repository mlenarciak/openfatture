import type { APIRoute } from 'astro';
import { yaml } from '../api-contract';

export const GET: APIRoute = () => new Response(yaml, {
  headers: { 'Content-Type': 'application/yaml', 'Content-Disposition': 'attachment; filename="openapi.v1.yaml"' },
});
