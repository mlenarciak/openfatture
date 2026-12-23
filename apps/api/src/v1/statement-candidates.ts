import type { z } from 'zod';
import { booksQuery, type Storage, type TenantScope } from '../repo/index.js';
import { checkPayment } from './collections-store.js';
import type { paymentFilter, PaymentReview } from './statement-matching-schema.js';
import { inspectCash } from './statement-payment.js';
import { verifyHead } from './statements-review.js';

function stateOf(row: PaymentReview) {
  if (!row.eligible) return 'cancelled';
  if (row.remaining === '0.00') return 'matched';
  return row.matched === '0.00' ? 'unmatched' : 'partial';
}

/** Bound work by examined payment rows. A match always needs a fresh review of this specific posting. */
export async function candidates(storage: Storage, scope: TenantScope, query: z.output<typeof paymentFilter>) {
  const { cursor, limit, ...filters } = query;
  const page = await storage.repository.list(await storage.cursors(), {
    binding: { list: 'payment_reconciliations', scope, filters },
    query: { ...booksQuery(scope, 'PAY'), order: 'desc' },
    limit: Math.min(limit, 10), consistent: true, ...(cursor && { cursor }),
  });
  const data: PaymentReview[] = [];
  for (let i = 0; i < page.items.length; i += 4) {
    const batch = await Promise.all(page.items.slice(i, i + 4).map(async raw => {
      const row = checkPayment(scope, raw);
      if ((filters.period && !row.date.startsWith(filters.period)) || (filters.side && filters.side !== row.side) ||
          (filters.document && filters.document !== row.document)) return;
      const { data: header } = await inspectCash(storage, scope, row.id, raw);
      if (filters.direction && filters.direction !== header.direction) return;
      await verifyHead(storage, scope, header);
      const state = stateOf(header);
      if (filters.state === 'all' || filters.state === state ||
          (filters.state === 'available' && (state === 'unmatched' || state === 'partial'))) return header;
    }));
    for (const header of batch) if (header) data.push(header);
  }
  return { object: 'list' as const, data, next_cursor: page.next_cursor, has_more: page.has_more };
}
