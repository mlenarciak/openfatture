import { config } from 'zod/v4/core';

// Both lazy workspaces import this before constructing schemas. Even Zod's caught eval probe
// violates script-src 'self'. Use its interpreter without loading validation on the landing page.
config({ jitless: true });
