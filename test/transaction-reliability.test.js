import test from 'node:test';
import assert from 'node:assert/strict';
import { connect, tempCredentials } from './helpers/harness.js';
import { BUSINESS, TOKEN, createFakeWave } from './helpers/fake-wave.js';
import { ACC, SESSION, combineFakes, createFakeInternal, makeTx } from './helpers/fake-internal.js';
import { buildPatch } from '../src/tools/transactions-live.js';
import { validateTransactionPage } from '../src/wave/transaction-pages.js';
import { auditTransactions, readAllTransactions } from '../src/wave/read-only-audit.js';

const tx = (n, amount = '10', currency = 'CAD', category = ACC.marketing) => ({
  ...makeTx(n, { date: '2026-10-01', amount, category }), currency: { code: currency },
});
async function open(t, transactions = [tx(1)], env = {}) {
  const internal = createFakeInternal({ transactions });
  const h = await connect(combineFakes(createFakeWave(), internal), {
    credentials: tempCredentials(`WAVE_ACCESS_TOKEN=${TOKEN}\nWAVE_SESSION_TOKEN=${SESSION}\n`),
    env: { WAVE_BUSINESS_ID: BUSINESS.id, ...env },
  });
  t.after(h.close);
  return { ...h, internal };
}

test('lists retain currencies in summary and full detail and never combine unlike page amounts', async (t) => {
  const h = await open(t, [tx(1, '100', 'CAD'), tx(2, '100', 'USD')]);
  for (const detail of ['summary', 'full']) {
    const r = await h.call('wave_list_transactions', { detail });
    assert.equal(r.isError, false, r.text);
    assert.deepEqual(r.json.items.map(x => x.currency), ['CAD', 'USD']);
    assert.deepEqual(r.json.pageTotals, [
      { currency: 'CAD', deposits: '0.00', withdrawals: '100.00' },
      { currency: 'USD', deposits: '0.00', withdrawals: '100.00' },
    ]);
  }
});

test('summary overflow groups remain separate by currency', async (t) => {
  const h = await open(t, [tx(1, '100'), tx(2, '20', 'CAD', ACC.uncat), tx(3, '10', 'USD')]);
  const r = await h.call('wave_summarize_transactions', { maxGroups: 1 });
  assert.equal(r.isError, false, r.text);
  assert.deepEqual(r.json.otherGroups.map(x => [x.currency, x.withdrawals]), [['CAD', '20.00'], ['USD', '10.00']]);
  assert.deepEqual(r.json.totals.map(x => [x.currency, x.withdrawals]), [['CAD', '120.00'], ['USD', '10.00']]);
});

test('summary rejects a repeated upstream page instead of double-counting it', async (t) => {
  const h = await open(t);
  const original = h.ctx.internal.fetch;
  let pages = 0;
  h.ctx.internal.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (!body.query.includes('query ListTransactions')) return original(url, init);
    delete body.variables.after;
    const data = await (await original(url, { ...init, body: JSON.stringify(body) })).json();
    const conn = data.data.business.transactions;
    conn.edges[0].cursor = `cursor-${++pages}`;
    conn.pageInfo = { hasNextPage: pages === 1, endCursor: conn.edges[0].cursor };
    return Response.json(data);
  };
  const r = await h.call('wave_summarize_transactions');
  assert.equal(r.isError, true);
  assert.match(r.text, /duplicate transaction/);
  assert.equal(pages, 2);
});

test('pagination fails closed on missing metadata, missing currency, or non-advancing cursors', () => {
  const good = () => ({ edges: [{ cursor: 'next', node: tx(1) }], pageInfo: { hasNextPage: true, endCursor: 'next' } });
  for (const connection of [null, { edges: [] }, { edges: [], pageInfo: { hasNextPage: true, endCursor: 'next' } }]) {
    assert.throws(() => validateTransactionPage(connection), /pagination failed/);
  }
  assert.throws(() => validateTransactionPage(good(), { after: 'next' }), /repeated cursor/);
  const missing = good();
  delete missing.edges[0].node.currency;
  assert.throws(() => validateTransactionPage(missing), /missing currency/);
  const duplicate = good();
  duplicate.edges.push({ ...duplicate.edges[0], cursor: 'second' });
  assert.throws(() => validateTransactionPage(duplicate), /duplicate transaction/);
});

test('read-only guard rejects writes before authentication or network access on both clients', async (t) => {
  const h = await open(t, undefined, { WAVE_MCP_READ_ONLY: '1' });
  let requests = 0;
  for (const client of [h.ctx.client, h.ctx.internal]) {
    client.fetch = async () => { requests++; throw new Error('unexpected request'); };
    for (const document of ['mutation X { x }', 'query A { x } mutation B { y }', 'subscription S { x }']) {
      await assert.rejects(client.request(document), /only runs queries/);
    }
  }
  assert.equal(requests, 0);
  const names = (await h.client.listTools()).tools.map(x => x.name);
  assert.ok(!names.includes('wave_update_transaction') && !names.includes('wave_delete_transaction'));
});

test('preview is allowed but saving without its sequence or with a stale sequence is rejected', async (t) => {
  const h = await open(t);
  const preview = await h.call('wave_update_transaction', { id: 'tx-1', categoryId: ACC.uncat.id, dryRun: true });
  assert.equal(preview.isError, false, preview.text);
  const missing = await h.call('wave_update_transaction', { id: 'tx-1', categoryId: ACC.uncat.id });
  assert.match(missing.text, /requires expectedSequence/);
  h.internal.txs[0].sequence++;
  const stale = await h.call('wave_update_transaction', { id: 'tx-1', categoryId: ACC.uncat.id, expectedSequence: preview.json.current.sequence });
  assert.match(stale.text, /changed since you read/);
  assert.equal(h.internal.calls.filter(x => x.name === 'TransactionPatch').length, 0);
});

test('category-only save is reread and verifies that other fields were preserved', async (t) => {
  const fixture = tx(1);
  fixture.notes = 'Preserve this';
  fixture.lineItems[0].vendor = { id: 'vendor', name: 'Vendor' };
  fixture.lineItems[0].tags = [{ id: 'tag', name: 'Tag' }];
  const h = await open(t, [fixture]);
  const r = await h.call('wave_update_transaction', { id: 'tx-1', categoryId: ACC.uncat.id, expectedSequence: 1 });
  assert.equal(r.isError, false, r.text);
  assert.deepEqual(r.json.verification, { readBack: true, otherFieldsPreserved: true });
  assert.deepEqual(h.internal.calls.map(x => x.name), ['GetTransaction', 'TransactionPatch', 'GetTransaction']);
  assert.equal(r.json.transaction.notes, fixture.notes);
});

test('unexpected field changes after a category save are reported as applied but unverified, without retry', async (t) => {
  const h = await open(t);
  const original = h.ctx.internal.fetch;
  h.ctx.internal.fetch = async (url, init) => {
    if (JSON.parse(init.body).query.includes('mutation TransactionPatch')) h.internal.txs[0].notes = 'Unexpected change';
    return original(url, init);
  };
  const r = await h.call('wave_update_transaction', { id: 'tx-1', categoryId: ACC.uncat.id, expectedSequence: 1 });
  assert.equal(r.isError, true);
  assert.match(r.text, /edit applied, but verification failed.*other than the category.*do not retry/);
  assert.equal(h.internal.calls.filter(x => x.name === 'TransactionPatch').length, 1);
});

test('read-back failure never retries an already-applied edit', async (t) => {
  const h = await open(t);
  const original = h.ctx.internal.fetch;
  let reads = 0;
  h.ctx.internal.fetch = async (url, init) => {
    if (JSON.parse(init.body).query.includes('query GetTransaction') && ++reads > 1) {
      return Response.json({ errors: [{ message: 'Read-back unavailable' }] });
    }
    return original(url, init);
  };
  const r = await h.call('wave_update_transaction', { id: 'tx-1', categoryId: ACC.uncat.id, expectedSequence: 1 });
  assert.equal(r.isError, true);
  assert.match(r.text, /edit applied, but verification failed.*do not retry/);
  assert.equal(h.internal.calls.filter(x => x.name === 'TransactionPatch').length, 1);
});

test('split paths respect category and tax permissions and require explicit removal consent', () => {
  const fixture = tx(1);
  fixture.detailActions.category = false;
  assert.throws(() => buildPatch(fixture, { lines: [{ order: 1, accountId: ACC.uncat.id, amount: '10' }] }), /does not allow changing the category/);
  fixture.detailActions.category = true;
  fixture.detailActions.salesTax = false;
  assert.throws(() => buildPatch(fixture, { lines: [{ order: 1, accountId: ACC.marketing.id, amount: '10', salesTax: [] }] }), /sales tax/);
  delete fixture.detailActions;
  assert.throws(() => buildPatch(fixture, { categoryId: ACC.uncat.id }), /did not supply permission/);
  const split = tx(2);
  split.lineItems = [{ ...split.lineItems[0], amount: '5' }, { ...split.lineItems[0], order: 2, amount: '5' }];
  const args = { lines: [{ order: 1, accountId: ACC.marketing.id, amount: '10' }] };
  assert.throws(() => buildPatch(split, args), /allowLineRemoval/);
  assert.equal(buildPatch(split, { ...args, dryRun: true }).warnings.length, 1);
  assert.equal(buildPatch(split, { ...args, allowLineRemoval: true }).input.lineItems.length, 1);
});

test('full audit reads 257 same-date transactions twice, beyond the summary scan limit, without writes', async (t) => {
  const h = await open(t, Array.from({ length: 257 }, (_, i) => tx(i + 1)), { WAVE_MCP_READ_ONLY: '1', WAVE_MCP_SCAN_LIMIT: '100' });
  const r = await auditTransactions(h.ctx, BUSINESS.id);
  assert.equal(r.count, 257);
  assert.equal(new Set(r.transactions.map(x => x.id)).size, 257);
  assert.deepEqual(r.pages, [3, 3]);
  assert.equal(r.stableAcrossTwoPasses, true);
  assert.match(r.externalReconciliation, /Not performed/);
  assert.ok(h.internal.calls.every(x => x.name === 'ListTransactions'));
  await assert.rejects(readAllTransactions(h.ctx, BUSINESS.id, { maxTransactions: 100 }), /no complete snapshot/);
});

test('audit rejects changes between passes and requires read-only configuration', async (t) => {
  const h = await open(t, undefined, { WAVE_MCP_READ_ONLY: '1' });
  const original = h.ctx.internal.fetch;
  let requests = 0;
  h.ctx.internal.fetch = (url, init) => {
    if (++requests === 2) h.internal.txs[0].sequence++;
    return original(url, init);
  };
  await assert.rejects(auditTransactions(h.ctx, BUSINESS.id), /changed between audit passes/);
  h.ctx.config.readOnly = false;
  await assert.rejects(readAllTransactions(h.ctx, BUSINESS.id), /require read-only/);
});
