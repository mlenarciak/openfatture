// The signed-in workspace, loaded as one chunk on entry (as pages.tsx was): public visitors download none of it,
// and one chunk compresses better than one per feature at the current size. Split it per feature when a feature
// grows large enough to be worth its own request.
import './browser-validation';

export { AppShell } from './shell';
export { Overview } from '@/features/overview/overview-page';
export { Documents } from '@/features/documents/documents-page';
export { Clients } from '@/features/clients/clients-page';
export { Payments } from '@/features/payments/payments-page';
export { Connections } from '@/features/connections/connections-page';
