import { channel } from 'node:diagnostics_channel';
import { writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { afterAll, inject } from 'vitest';
import type { FastifyInstance } from 'fastify';

declare module 'vitest' {
  interface ProvidedContext { operationDirectory: string }
}

// Fastify publishes a new instance before its routes are installed. Record only the static
// route template, method and outcome. No headers, payloads, query strings or tenant IDs.
const observed = new Set<string>();
const directory = inject('operationDirectory');
const initialization = channel('fastify.initialization');
function observe(message: unknown) {
  const { fastify } = message as { fastify: FastifyInstance };
  fastify.addHook('onResponse', async (request, reply) => {
    const route = request.routeOptions.url;
    if (route?.startsWith('/v1/')) {
      const path = route.replace(/:(\w+)/g, '{$1}');
      observed.add(`${request.method} ${path} ${reply.statusCode}`);
    }
  });
}
initialization.subscribe(observe);
afterAll(() => {
  initialization.unsubscribe(observe);
  writeFileSync(join(directory, randomUUID()), [...observed].join('\n'));
});
