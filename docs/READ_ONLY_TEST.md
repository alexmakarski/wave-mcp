# Read-only account test

This fork uses the existing Wave web-app API. No new service or dependency is
required. A valid browser session is still necessary; expiry requires a new
login. The connector cannot automatically renew that session.

## Setup

Use Node 22.18+ (the locked development dependencies require this) and run
`npm ci --ignore-scripts`. Set these variables in the client or terminal:

```sh
export WAVE_MCP_READ_ONLY=1
export WAVE_MCP_TOOLSETS=context,accounts,transactions,ledger,reports
export WAVE_CREDENTIALS_FILE="$HOME/.config/wave-mcp-readonly/credentials.env"
export WAVE_MCP_DATA_DIR="$HOME/.local/share/wave-mcp-readonly"
node bin/wave-mcp.js login
```

The login command accepts a Wave web-app request copied from DevTools, with
terminal echo disabled. Paste into that prompt, not a shell command or chat.
Only its token is stored, in a file with mode 0600. No credentials belong in
this repository. Login validation performs queries only.

Register the local checkout's `bin/wave-mcp.js` with your MCP client using the
same environment. Read-only mode hides all Wave write tools and rejects
GraphQL mutations and subscriptions in both API clients before network access.
The underlying browser token is not itself restricted to read-only by Wave;
keep using the configured read-only process for this test.

## Account audit

```sh
node scripts/read-only-audit.mjs --list-businesses
node scripts/read-only-audit.mjs --business-id 'ID_FROM_THE_LIST'
```

The audit script forces read-only mode even if the environment flag is absent.
It walks all active transactions without date/category/source filters twice,
rejects malformed pages, duplicate IDs and repeated cursors, and requires the
two observed snapshots to match. It has a separate explicit maximum of 100,000
transactions; reaching it before completion is an error, not a partial success.
Use `--max-transactions` to change that ceiling. The MCP summary's default
5,000-row limit and response-size caps do not limit this audit.

It saves full transaction details under `$WAVE_MCP_DATA_DIR/audits/`, with file
mode 0600, and prints only the snapshot path, counts, page counts, and original-
currency totals. `--output` can select another private path; existing files are
never overwritten. Account snapshots are financial data and should stay outside
the repository.

Two matching scans establish a stable observed snapshot. They do **not** prove
that Wave returned every record. Compare the snapshot against a fresh official
Wave accounting export, distinguishing transaction counts from split-line counts
and reconciling each account/currency separately. Journal entries and transfers
need line-level comparison; page deposit/withdrawal totals are not account balances
or a converted profit-and-loss report. No live writes are part of this test.

## Changes from upstream

- Summary transaction rows always include currency. `pageTotals` is one currency-
  labeled object for one currency, an array of such objects for multiple currencies,
  or an empty array for an empty page. No FX conversion is implied.
- Summary `otherGroups` follows the same single/multiple-currency convention.
- Pagination rejects missing metadata, missing currencies, repeated IDs within a
  page, and non-advancing cursors. Multi-page summaries and the audit also detect
  repeated IDs/cursors across pages. Independent MCP list calls cannot remember
  the IDs from a caller's earlier pages; use the audit for a verified traversal.
- Saving a transaction requires `expectedSequence` from the reviewed read or
  preview. Previewing (`dryRun: true`) does not require it. Deletion also requires
  a reviewed sequence. Previewing alone never authorizes a later save.
- Split edits check category/tax/split permissions when relevant. Unknown edit
  permissions fail closed. Omitting an existing split line requires explicit
  `allowLineRemoval: true` when saving; dry runs may preview that removal.
- Successful edits are independently fetched again and compared with the mutation
  response. Category-only edits additionally verify preservation of all other
  queried fields, except the expected sequence change. This cannot check fields
  that Wave does not expose. Other edit types may legitimately recalculate fields;
  their preservation is not claimed. Verification failures explicitly state that
  the write may already be applied and must not be automatically retried.

The fork retains Wave's restrictions and the existing summary scan-limit warning.
It cannot make an undocumented API stable, renew a browser session, guarantee
that AI chooses the correct accounting category, or establish completeness without
an independent export reconciliation.
