import { handle } from '@openfatture/fatturapa-worker/handler';
import { buildApp } from './app.js';
// Local and self-hosted: the fatturapa worker runs in process (hosted, it is a separate Lambda with no data access).
const app = buildApp({ logger: true, fatturapaWorker: handle });
await app.listen({ port: Number(process.env.API_PORT || process.env.PORT || 3001), host: process.env.HOST ?? '127.0.0.1' });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { await app.close(); process.exit(0); });
