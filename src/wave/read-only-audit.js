import { isDeepStrictEqual } from 'node:util';
import { IOPS } from './internal-operations.js';
import { WaveError } from './errors.js';
import { transactionTotals, validateTransactionPage } from './transaction-pages.js';

/** Unfiltered full-detail reads, independent of MCP response caps and summary scan limits. */
export async function readAllTransactions(ctx, businessId, { maxTransactions = 100_000 } = {}) {
  if (!ctx.config.readOnly) throw new WaveError('Account audits require read-only mode.', { code: 'READ_ONLY' });
  if (!Number.isSafeInteger(maxTransactions) || maxTransactions < 1) throw new Error('maxTransactions must be a positive integer');
  const ids = new Set(), cursors = new Set(), transactions = [];
  let cursor, pages = 0;
  for (;;) {
    const data = await ctx.internal.request(IOPS.ListTransactions, { businessId, first: 100, after: cursor, filters: {}, sort: ['DATE_ASC'] });
    const conn = validateTransactionPage(data.business?.transactions, { after: cursor, ids, cursors });
    transactions.push(...conn.edges.map(e => e.node));
    pages++;
    if (transactions.length > maxTransactions || (transactions.length === maxTransactions && conn.pageInfo.hasNextPage)) {
      throw new WaveError(`Audit exceeded maxTransactions=${maxTransactions}; no complete snapshot was produced.`, { code: 'SCAN_LIMIT' });
    }
    if (!conn.pageInfo.hasNextPage) return { transactions, pages };
    cursor = conn.pageInfo.endCursor;
  }
}

/** Two matching walks establish a stable observed snapshot, not agreement with an external export. */
export async function auditTransactions(ctx, businessId, options) {
  const first = await readAllTransactions(ctx, businessId, options);
  const second = await readAllTransactions(ctx, businessId, options);
  const byId = new Map(second.transactions.map(tx => [tx.id, tx]));
  if (first.transactions.length !== second.transactions.length || first.transactions.some(tx => !isDeepStrictEqual(tx, byId.get(tx.id)))) {
    throw new WaveError('Transactions changed between audit passes. Rerun when the books are stable; no complete snapshot was produced.', { code: 'UNSTABLE_READ' });
  }
  return {
    businessId, readOnly: true, stableAcrossTwoPasses: true,
    externalReconciliation: 'Not performed: compare this snapshot with a fresh official Wave export.',
    count: first.transactions.length, pages: [first.pages, second.pages],
    totalsByCurrency: transactionTotals(first.transactions), transactions: first.transactions,
  };
}
