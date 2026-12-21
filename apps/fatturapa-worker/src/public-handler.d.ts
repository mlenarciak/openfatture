import type { WorkerResponse } from './contract.js';

// Keep pdfmake's global DOM declarations out of server-only consumers of the local test worker.
export declare function handle(event: unknown): Promise<WorkerResponse>;
