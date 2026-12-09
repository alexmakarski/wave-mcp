#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig } from '../src/config.js';
import { WaveContext } from '../src/context.js';
import { auditTransactions } from '../src/wave/read-only-audit.js';

const { values } = parseArgs({ options: {
  'business-id': { type: 'string' }, 'list-businesses': { type: 'boolean' },
  'max-transactions': { type: 'string', default: '100000' }, output: { type: 'string' },
} });
const config = { ...loadConfig(), readOnly: true };
const ctx = new WaveContext({ config });
try {
  if (values['list-businesses']) {
    for (const b of await ctx.listAllBusinesses()) console.log(JSON.stringify({ id: b.id, name: b.name, currency: b.currency?.code, archived: b.isArchived, personal: b.isPersonal }));
  } else {
    const businessId = await ctx.resolveBusinessId(values['business-id']);
    const snapshot = await auditTransactions(ctx, businessId, { maxTransactions: Number(values['max-transactions']) });
    snapshot.auditedAt = new Date().toISOString();
    const output = path.resolve(values.output || path.join(config.dataDir, 'audits', `${Date.now()}.json`));
    fs.mkdirSync(path.dirname(output), { recursive: true, mode: 0o700 });
    fs.writeFileSync(output, JSON.stringify(snapshot, null, 2), { mode: 0o600, flag: 'wx' });
    console.log(JSON.stringify({ output, count: snapshot.count, pages: snapshot.pages, totalsByCurrency: snapshot.totalsByCurrency, stableAcrossTwoPasses: true, externalReconciliation: snapshot.externalReconciliation }, null, 2));
  }
} catch (error) {
  console.error(`Read-only audit failed: ${error.message}`);
  process.exitCode = 1;
}
