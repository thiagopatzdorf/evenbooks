// Reports. Balances come from the monthly table plus the lines of the one broken month, so cost does not grow with history.
import { addDays, date, daysBetween, fiscalStart, format, iso, lastYear, refuse } from './money.js';
import { AP, AR, account, accountsOf, cursor, limit } from './ledger.js';

/** Map code -> balance (debit positive) with everything dated up to `d`, inclusive. */
export async function balancesAt(c, d) {
  const month = addDays(d, 1).endsWith('-01') ? addDays(d, 1).slice(0, 7) : d.slice(0, 7), m = new Map();
  const st = [c.db.prepare('SELECT account, SUM(amount) s FROM balances WHERE org = ? AND month < ? GROUP BY account').bind(c.org.id, month)];
  if (month === d.slice(0, 7)) st.push(c.db.prepare('SELECT account, SUM(amount) s FROM lines WHERE org = ? AND date BETWEEN ? AND ? GROUP BY account').bind(c.org.id, `${month}-01`, d));
  for (const r of await c.db.batch(st)) for (const x of r.results) m.set(x.account, (m.get(x.account) || 0) + Number(x.s));
  return m;
}
async function between(c, from, to) {
  const a = await balancesAt(c, addDays(from, -1)), b = await balancesAt(c, to);
  for (const [k, v] of a) b.set(k, (b.get(k) || 0) - v);
  return b;
}
function period(c, a) {
  const to = a.to ? date(a.to, 'to') : iso(c.now), from = a.from ? date(a.from, 'from') : fiscalStart(to, c.org.fy_month);
  return from > to ? refuse('date', 'from: must come before to') : { from, to };
}

export async function profitLoss(c, a) {
  const { from, to } = period(c, a), acc = await accountsOf(c), F = (n) => format(n, c.org.exp);
  const cmp = a.compare || 'none';
  if (!['none', 'previous_period', 'previous_year'].includes(cmp)) refuse('compare', 'compare: none, previous_period or previous_year');
  const prev = cmp === 'none' ? null : cmp === 'previous_year' ? { from: lastYear(from), to: lastYear(to) } : { from: addDays(from, -daysBetween(from, to) - 1), to: addDays(from, -1) };
  const now = await between(c, from, to), old = prev && await between(c, prev.from, prev.to);
  const sec = (test, sign) => {
    let t = 0, p = 0; const rows = [];
    for (const x of acc.filter(test)) {
      const v = sign * (now.get(x.code) || 0) || 0, w = old ? sign * (old.get(x.code) || 0) || 0 : 0;
      t += v; p += w;
      if (v || w) rows.push({ account: x.code, name: x.name, amount: F(v), ...(old ? { previous: F(w) } : {}) });
    }
    return { t, p, out: { accounts: rows, total: F(t), ...(old ? { previous_total: F(p) } : {}) } };
  };
  const inc = sec((x) => x.type === 'income', -1), cogs = sec((x) => x.type === 'expense' && x.detail === 'cogs', 1), exp = sec((x) => x.type === 'expense' && x.detail !== 'cogs', 1);
  return { report: 'profit_and_loss', company: c.org.name, currency: c.org.currency, basis: 'accrual', from, to, ...(prev ? { previous: prev } : {}), income: inc.out, cost_of_goods_sold: cogs.out, gross_profit: F(inc.t - cogs.t), expenses: exp.out, net_income: F(inc.t - cogs.t - exp.t),
    ...(old ? { previous_gross_profit: F(inc.p - cogs.p), previous_net_income: F(inc.p - cogs.p - exp.p) } : {}) };
}

export async function balanceSheet(c, a) {
  const d = a.date ? date(a.date) : iso(c.now), fy = fiscalStart(d, c.org.fy_month), acc = await accountsOf(c), F = (n) => format(n, c.org.exp);
  const now = await balancesAt(c, d), before = await balancesAt(c, addDays(fy, -1));
  const sec = (type, sign) => { let t = 0; const rows = []; for (const x of acc.filter((y) => y.type === type)) { const v = sign * (now.get(x.code) || 0) || 0; t += v; if (v) rows.push({ account: x.code, name: x.name, amount: F(v) }); } return { t, rows }; };
  const profit = (m) => { let t = 0; for (const x of acc) if (x.type === 'income' || x.type === 'expense') t -= m.get(x.code) || 0; return t; };
  const as = sec('asset', 1), li = sec('liability', -1), eq = sec('equity', -1), kept = profit(before) || 0, year = profit(now) - kept || 0;
  // no closing entries: past profit shows up as retained earnings by itself on the first day of the fiscal year
  if (kept) eq.rows.push({ name: 'Retained earnings (earlier years)', amount: F(kept) });
  if (year) eq.rows.push({ name: `Net income since ${fy}`, amount: F(year) });
  const te = eq.t + kept + year;
  return { report: 'balance_sheet', company: c.org.name, currency: c.org.currency, basis: 'accrual', date: d, assets: { accounts: as.rows, total: F(as.t) }, liabilities: { accounts: li.rows, total: F(li.t) }, equity: { accounts: eq.rows, total: F(te) }, liabilities_and_equity: F(li.t + te), balanced: as.t === li.t + te };
}

export async function trialBalance(c, a) {
  const d = a.date ? date(a.date) : iso(c.now), m = await balancesAt(c, d), F = (n) => format(n, c.org.exp);
  let dr = 0, cr = 0;
  const rows = (await accountsOf(c)).filter((x) => m.get(x.code)).map((x) => { const v = m.get(x.code); if (v > 0) dr += v; else cr -= v; return { account: x.code, name: x.name, type: x.type, ...(v > 0 ? { debit: F(v) } : { credit: F(-v) }) }; });
  return { report: 'trial_balance', company: c.org.name, currency: c.org.currency, date: d, accounts: rows, total_debit: F(dr), total_credit: F(cr), balanced: dr === cr };
}

export async function ledger(c, a) {
  const acc = await c.db.prepare('SELECT code, name, type FROM accounts WHERE org = ? AND code = ?').bind(c.org.id, String(a.account ?? '')).first() || await account(c, a.account), { from, to } = period(c, a), lim = limit(a.limit, 500), cur = cursor(a.cursor, /^(\d{4}-\d\d-\d\d)\|([\w]+)\|(\d+)\|(-?\d+)$/);
  const open = cur ? Number(cur[4]) : (await balancesAt(c, addDays(from, -1))).get(acc.code) || 0, F = (n) => format(n, c.org.exp);
  const r = (await c.db.prepare(`SELECT l.entry, l.n, l.date, l.amount, l.memo, e.no, e.memo entry_memo, e.source, k.name contact FROM lines l JOIN entries e ON e.org = l.org AND e.id = l.entry LEFT JOIN contacts k ON k.org = l.org AND k.id = l.contact
    WHERE l.org = ?1 AND l.account = ?2 AND l.date BETWEEN ?3 AND ?4 AND (l.date, l.entry, l.n) > (?3, ?5, ?6) ORDER BY l.date, l.entry, l.n LIMIT ?7`).bind(c.org.id, acc.code, cur ? cur[1] : from, to, cur ? cur[2] : '', cur ? Number(cur[3]) : 0, lim + 1).all()).results;
  let run = open;
  const rows = r.slice(0, lim).map((l) => ({ entry: l.entry, no: l.no, date: l.date, memo: l.memo || l.entry_memo, ...(l.contact ? { contact: l.contact } : {}), ...(l.amount > 0 ? { debit: F(l.amount) } : { credit: F(-l.amount) }), balance: F(run += l.amount) })), z = r[lim - 1];
  return { report: 'ledger', account: acc.code, name: acc.name, currency: c.org.currency, from, to, opening_balance: F(open), lines: rows, closing_balance: F(run), next_cursor: r.length > lim ? `${z.date}|${z.entry}|${z.n}|${run}` : null };
}

const BUCKETS = ['current', '1_30', '31_60', '61_90', 'over_90'];
export async function aging(c, a) {
  if (!['invoice', 'bill'].includes(a.kind)) refuse('kind', 'kind: invoice (who owes you) or bill (who you owe)');
  const today = iso(c.now), B = `CASE WHEN due >= ?3 THEN 0 ELSE MIN(4, (CAST(julianday(?3) - julianday(due) AS INTEGER) - 1) / 30 + 1) END`;
  const r = (await c.db.prepare(`SELECT contact, k.name, ${B} b, SUM(total - paid) s FROM docs d JOIN contacts k ON k.org = d.org AND k.id = d.contact WHERE d.org = ?1 AND kind = ?2 AND void = 0 AND paid < total GROUP BY contact, b ORDER BY k.name`).bind(c.org.id, a.kind, today).all()).results;
  const by = new Map(), tot = [0, 0, 0, 0, 0], F = (n) => format(n, c.org.exp), show = (v) => ({ ...Object.fromEntries(BUCKETS.map((b, i) => [b, F(v[i])])), total: F(v.reduce((s, x) => s + x, 0)) });
  for (const x of r) { const v = by.get(x.contact) || { name: x.name, v: [0, 0, 0, 0, 0] }; v.v[x.b] += Number(x.s); tot[x.b] += Number(x.s); by.set(x.contact, v); }
  const led = (a.kind === 'invoice' ? 1 : -1) * ((await balancesAt(c, '9998-12-31')).get(a.kind === 'invoice' ? AR : AP) || 0) || 0, sum = tot.reduce((s, x) => s + x, 0);
  // imported history or a manual entry can move the control account without a document: say so instead of hiding it
  return { report: 'aging', kind: a.kind, currency: c.org.currency, date: today, contacts: [...by].map(([k, v]) => ({ contact_id: k, contact: v.name, ...show(v.v) })), total: show(tot), ledger_balance: F(led), not_in_documents: F(led - sum) };
}

export async function taxSummary(c, a) {
  const { from, to } = period(c, a), F = (n) => format(n, c.org.exp);
  const r = (await c.db.prepare(`SELECT l.tax_code code, t.name, t.rate, t.recoverable, d.kind, SUM(l.net) net, SUM(l.tax) tax FROM docs d JOIN doc_lines l ON l.org = d.org AND l.doc = d.id JOIN taxes t ON t.org = d.org AND t.code = l.tax_code
    WHERE d.org = ?1 AND d.kind IN ('invoice', 'bill') AND d.date BETWEEN ?2 AND ?3 AND d.void = 0 GROUP BY l.tax_code, d.kind`).bind(c.org.id, from, to).all()).results;
  const by = new Map(); let due = 0;
  for (const x of r) { const v = by.get(x.code) || { tax: x.code, name: x.name, percent: format(x.rate, 4).replace(/\.?0+$/, ''), sales: 0, collected: 0, purchases: 0, recoverable: 0 }; if (x.kind === 'invoice') { v.sales = Number(x.net); v.collected = Number(x.tax); due += v.collected; } else { v.purchases = Number(x.net); v.recoverable = x.recoverable ? Number(x.tax) : 0; due -= v.recoverable; } by.set(x.code, v); }
  return { report: 'tax_summary', currency: c.org.currency, from, to, taxes: [...by.values()].map((v) => ({ ...v, sales: F(v.sales), collected: F(v.collected), purchases: F(v.purchases), recoverable: F(v.recoverable) })), net_tax: F(due) };
}

export async function overview(c) {
  const today = iso(c.now), y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7)), start = m === 12 ? `${y}-01` : `${y - 1}-${String(m + 1).padStart(2, '0')}`, F = (n) => format(n, c.org.exp), o = c.org.id;
  const acc = await accountsOf(c), kind = new Map(acc.map((x) => [x.code, x])), now = await balancesAt(c, today);
  const [mon, docs, todo] = (await c.db.batch([
    c.db.prepare('SELECT account, month, amount FROM balances WHERE org = ? AND month >= ? AND month <= ?').bind(o, start, today.slice(0, 7)),
    c.db.prepare("SELECT kind, COUNT(*) n, SUM(total - paid) s, SUM(due < ?2) late, SUM(CASE WHEN due < ?2 THEN total - paid ELSE 0 END) late_s FROM docs WHERE org = ?1 AND kind IN ('invoice', 'bill') AND void = 0 AND paid < total GROUP BY kind").bind(o, today),
    c.db.prepare('SELECT account, COUNT(*) n FROM bank_lines INDEXED BY bank_todo WHERE org = ? AND entry IS NULL AND ignored = 0 GROUP BY account').bind(o),
  ])).map((r) => r.results);
  const months = Array.from({ length: 12 }, (_, i) => { const k = (m + i) % 12 + 1; return { month: `${k > m ? y - 1 : y}-${String(k).padStart(2, '0')}`, income: 0, expenses: 0 }; }), at = new Map(months.map((x) => [x.month, x]));
  for (const b of mon) { const t = kind.get(b.account)?.type, x = at.get(b.month); if (x && t === 'income') x.income -= b.amount; if (x && t === 'expense') x.expenses += b.amount; }
  const D = (k) => { const x = docs.find((v) => v.kind === k); return { open: x?.n || 0, total: F(Number(x?.s || 0)), overdue: Number(x?.late || 0), overdue_total: F(Number(x?.late_s || 0)) }; };
  const banks = acc.filter((x) => ['bank', 'credit_card'].includes(x.detail) && !x.archived).map((x) => ({ code: x.code, name: x.name, detail: x.detail, balance: F(now.get(x.code) || 0), to_review: Number(todo.find((t) => t.account === x.code)?.n || 0) }));
  return { company: { name: c.org.name, currency: c.org.currency }, date: today, cash: F(acc.filter((x) => x.detail === 'bank').reduce((s, x) => s + (now.get(x.code) || 0), 0)), banks, owed_to_you: D('invoice'), you_owe: D('bill'), months: months.map((x) => ({ month: x.month, income: F(x.income), expenses: F(x.expenses), net: F(x.income - x.expenses) })) };
}

/** Recomputes everything from the raw lines and compares with what the reports use. */
export async function integrity(c) {
  const o = c.org.id;
  const [sum, bad, drift, docs] = (await c.db.batch([
    c.db.prepare('SELECT COUNT(DISTINCT entry) n, COALESCE(SUM(amount), 0) s FROM lines WHERE org = ?').bind(o),
    c.db.prepare('SELECT entry FROM lines WHERE org = ? GROUP BY entry HAVING SUM(amount) <> 0 LIMIT 10').bind(o),
    c.db.prepare(`SELECT account, month, SUM(v) d FROM (SELECT account, month, amount v FROM balances WHERE org = ?1 UNION ALL SELECT account, substr(date, 1, 7), -amount FROM lines WHERE org = ?1) GROUP BY account, month HAVING d <> 0 LIMIT 10`).bind(o),
    c.db.prepare("SELECT d.id, d.number FROM docs d WHERE d.org = ? AND d.kind IN ('invoice', 'bill') AND d.paid <> (SELECT COALESCE(SUM(amount), 0) FROM payments p WHERE p.org = d.org AND p.doc = d.id AND p.void = 0) LIMIT 10").bind(o),
  ])).map((r) => r.results);
  return { ok: !Number(sum[0].s) && !bad.length && !drift.length && !docs.length, entries: Number(sum[0].n), sum_of_all_lines: format(Number(sum[0].s), c.org.exp), unbalanced_entries: bad.map((x) => x.entry), months_that_differ: drift.map((x) => ({ account: x.account, month: x.month })), documents_that_differ: docs.map((x) => x.number) };
}
