import { WaveError } from './errors.js';
import { fromMinor, toMinor } from '../format.js';

/** Reject incomplete or repeated pages rather than returning plausible partial totals. */
export function validateTransactionPage(connection, { after, ids = new Set(), cursors = new Set() } = {}) {
  const fail = (reason) => { throw new WaveError(`Transaction pagination failed: ${reason}. Restart the read; do not use these totals.`, { code: 'INVALID_PAGE' }); };
  if (!Array.isArray(connection?.edges) || typeof connection.pageInfo?.hasNextPage !== 'boolean') fail('missing edges or pageInfo');
  for (const edge of connection.edges) {
    if (!edge?.node?.id || typeof edge.cursor !== 'string' || !edge.cursor) fail('missing transaction ID or cursor');
    if (!edge.node.currency?.code) fail(`missing currency for ${edge.node.id}`);
    if (ids.has(edge.node.id)) fail(`duplicate transaction ${edge.node.id}`);
    if (cursors.has(edge.cursor) || edge.cursor === after) fail('repeated cursor');
    ids.add(edge.node.id);
    cursors.add(edge.cursor);
  }
  const { hasNextPage, endCursor } = connection.pageInfo;
  if (hasNextPage && (!connection.edges.length || !endCursor || endCursor === after || endCursor !== connection.edges.at(-1).cursor)) fail('continuation cursor did not advance');
  return connection;
}

/** Original-currency totals only; never add money denominated in different currencies. */
export function transactionTotals(transactions) {
  const totals = new Map();
  for (const tx of transactions) {
    const currency = tx.currency?.code;
    if (!currency) throw new WaveError(`Missing currency for transaction ${tx.id}.`, { code: 'BAD_RESPONSE' });
    if (!totals.has(currency)) totals.set(currency, { deposits: 0, withdrawals: 0 });
    const row = totals.get(currency);
    if (tx.direction === 'DEPOSIT') row.deposits += toMinor(tx.amount);
    if (tx.direction === 'WITHDRAWAL') row.withdrawals += toMinor(tx.amount);
  }
  return [...totals].map(([currency, row]) => ({ currency, deposits: fromMinor(row.deposits), withdrawals: fromMinor(row.withdrawals) }));
}
