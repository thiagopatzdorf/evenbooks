# Evenbooks

<!-- resumo: Contabilidade de partida dobrada aberta (MIT) para empresa pequena, no lugar de QuickBooks e Xero: faturas, contas, extrato, conciliação e relatórios, num processo e num arquivo SQLite, com REST e MCP; o próprio banco recusa lançamento que não fecha. -->

Open-source double-entry accounting for small businesses: invoices, bills, bank statements, reconciliation and reports.
One process, one SQLite file, no dependencies. Every operation is also a REST endpoint and an MCP tool, so an AI agent can keep the books.

```
node server.mjs        # Node 22.13+, http://127.0.0.1:4000, books in ./evenbooks.db
```

`PORT`, `HOST` and `EVENBOOKS_DB` change where it runs. After you create your company, `SIGNUP=off` refuses new ones. Put HTTPS in front before
opening it to a network. Backup: `sqlite3 evenbooks.db ".backup copy.db"`.

## What makes it different

**The rules of bookkeeping live in the database.** Triggers in [`src/schema.sql`](src/schema.sql) refuse an entry whose debits and credits differ, any edit or
deletion of a posted entry, and any date inside a locked period. A bug, a script or an agent writing straight to the file is refused too.
Mistakes are fixed with a reversing entry, and every entry says which key posted it.

- **Money is never a float.** Text in, integers inside, text out. Yen has no cents and Kuwaiti dinar has three decimals.
- **Statements without duplicates.** CSV, OFX, QFX and QBO. The same or an overlapping file adds nothing twice; two equal coffees on one day stay two.
- **Suggestions without a model.** Already in the ledger, open invoice or bill, or what you chose last time for that payee, in this order.
- **Ambiguous means asking.** `03/04/2026` with no other clue is an error, not a guess.
- **Safe for agents.** `request_id` makes retries harmless, keys are viewer, writer or owner, and paying more than is owed is refused by the database.

## Coming from QuickBooks or Xero

Export the **Journal** report for all dates as CSV and load it under Settings, or call `import_journal`. The first run writes nothing: it lists new accounts with a guessed type
and every transaction that does not balance. Leaving is the same: `export` gives you everything as CSV, and the journal file can be imported back.

The reader was written against the documented column layout and synthetic files. If a real export of yours fails, open an issue with the header row only.

## Agents

```
claude mcp add --transport http evenbooks http://127.0.0.1:4000/mcp --header "Authorization: Bearer eb_your_key"
```

REST is `POST /api/v1/<operation>` with JSON; the full list is at `/openapi.json`. Apps that only accept an address can use `/mcp/<key>`: treat that address as a password.

## Not there yet

Live bank connections, payroll, tax filing, more than one currency per company, inventory, cash-basis reports, credit notes, recurring invoices, sending email.
This is bookkeeping software, not tax or legal advice.

## Code

| file | what |
|---|---|
| `src/schema.sql` | tables and the triggers that enforce the rules |
| `src/operations.js` | every operation once; a new one is a new entry and becomes REST, OpenAPI and MCP |
| `src/ledger.js`, `docs.js`, `bank.js`, `reports.js` | posting, invoices and bills, statements, reports |
| `src/parse.js`, `migrate.js` | reading CSV/OFX/journals, import and export |
| `site/` + `build.mjs` | the page, bundled into `src/site.js` |
| `server.mjs` + `sqlite.mjs`, `worker.js` | self-hosted on Node, or Cloudflare Workers with D1 |

`npm test` runs everything. The reports are checked against brute force over 1,500 random entries.

MIT. QuickBooks and Xero belong to their owners; this project is not affiliated with them.
