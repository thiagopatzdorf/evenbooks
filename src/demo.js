// Twelve months of a small design studio, always relative to today. Same functions as real books, one atomic batch.
import { addDays, id, iso, sha256 } from './money.js';
import { stContact, stPost } from './ledger.js';
import { buildDoc, stDoc, stPay } from './docs.js';
import { payeeKey } from './parse.js';

export async function demoBooks(c) {
  const today = iso(c.now), y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7)), st = [], bank = [], post = [];
  const mon = (back, day) => { const t = new Date(Date.UTC(y, m - 1 - back, 1)); return `${t.toISOString().slice(0, 7)}-${String(day).padStart(2, '0')}`; };
  const tax = [{ code: 'NY', name: 'New York sales tax', rate: 88750, recoverable: 0 }];
  st.push(c.db.prepare('INSERT INTO taxes (org, code, name, rate, recoverable) VALUES (?, ?, ?, ?, 0)').bind(c.org.id, 'NY', tax[0].name, tax[0].rate));
  const who = Object.fromEntries(['Harbor Coffee Co.', 'Lumen Architects', 'Bright Dental', 'Fern & Oak', 'Paper Mill Press', 'Dana Ruiz (freelance)'].map((name) => [name, { id: id('ct'), name, email: name.includes('Harbor') ? 'ap@harborcoffee.example' : null, address: name.includes('Harbor') ? '12 Pier Street\nNew York, NY' : null }]));
  for (const k of Object.values(who)) st.push(stContact(c, k));
  const see = (d, amount, description, entry) => d <= today && bank.push([d, amount, description, entry]);
  const je = (d, memo, lines, source = 'journal') => { const e = { id: id('je'), date: d, memo, source, lines: lines.map(([account, amount]) => ({ account, amount })) }; post.push(e); return e.id; };
  je(mon(11, 1), 'Opening balances', [['1000', 1850000], ['1500', 640000], ['3000', -2490000]], 'opening');
  let no = 1001;
  const doc = (kind, name, date, due, number, lines, paidOn, text) => {
    if (date > today) return;
    const b = buildDoc(c, kind, { id: id(kind === 'invoice' ? 'inv' : 'bill'), number, contact: who[name].id, contact_name: name, date, due }, lines.map(([description, account, qty, price, tax_code]) => ({ description, account, qty: qty * 1000, price, tax_code })), tax);
    st.push(...stDoc(c, b));
    if (paidOn && paidOn <= today) { const p = stPay(c, b.doc, { date: paidOn, amount: b.doc.total, account: '1000' }); st.push(...p.st); see(paidOn, (kind === 'invoice' ? 1 : -1) * b.doc.total, text, p.entry.id); return null; }
    return b.doc;
  };
  const open = [];
  for (let k = 11; k >= 0; k--) {
    const g = 11 - k, late = k <= 1;
    doc('invoice', 'Harbor Coffee Co.', mon(k, 2), mon(k, 28), String(no++), [['Monthly design retainer', '4100', 1, 420000 + (g > 5 ? 60000 : 0)]], late ? null : mon(k, 21), 'ACH CREDIT HARBOR COFFEE CO');
    if (g % 2 === 0) open.push(doc('invoice', 'Lumen Architects', mon(k, 8), addDays(mon(k, 8), 30), String(no++), [['Brand system, milestone', '4100', 1, 610000 + g * 9000]], k <= 2 ? null : addDays(mon(k, 8), 26), 'LUMEN ARCHITECTS PAYMENT'));
    if (g % 3 === 1) open.push(doc('invoice', 'Bright Dental', mon(k, 12), addDays(mon(k, 12), 15), String(no++), [['Printed signage', '4000', 4, 32500, 'NY'], ['Installation', '4100', 1, 45000]], k <= 1 ? null : addDays(mon(k, 12), 14), 'BRIGHT DENTAL DEP'));
    if (g % 4 === 2) doc('invoice', 'Fern & Oak', mon(k, 18), addDays(mon(k, 18), 30), String(no++), [['Website design', '4100', 38, 12500]], k <= 3 ? null : addDays(mon(k, 18), 29), 'FERN AND OAK LLC');
    doc('bill', 'Dana Ruiz (freelance)', mon(k, 10), addDays(mon(k, 10), 14), `DR-${100 + g}`, [['Illustration', '5100', 14 + (g % 4) * 3, 7500]], k === 0 ? null : addDays(mon(k, 10), 12), 'ZELLE TO DANA RUIZ');
    if (g % 3 === 1) doc('bill', 'Paper Mill Press', mon(k, 13), addDays(mon(k, 13), 30), `PM${7700 + g}`, [['Print run', '5000', 1, 61200]], k <= 1 ? null : addDays(mon(k, 13), 20), 'PAPER MILL PRESS INV');
    for (const [day, text, acc, cents] of [[1, 'WEWORK MEMBERSHIP', '6550', 145000], [4, 'FIGMA MONTHLY RENEWAL', '6600', 7500], [5, 'ADOBE CREATIVE CLOUD', '6600', 8999], [9, 'GUSTO PAYROLL', '6500', 385000], [15, 'CON EDISON UTILITY', '6750', 11200 + (g * 731) % 4100], [17, 'BLUE BOTTLE COFFEE', '6400', 2140 + (g * 377) % 1900], [22, 'HISCOX INSURANCE', '6250', 9850], [25, 'MONTHLY SERVICE FEE', '6050', 1500]]) {
      const d = mon(k, day);
      if (d > today) continue;
      // the last five weeks are still waiting for review, so the demo has something to do
      see(d, -cents, `${text} ${1200 + g * 37}`, d >= addDays(today, -35) ? null : je(d, text, [[acc, cents], ['1000', -cents]], 'bank'));
    }
    if (g % 3 === 2) see(mon(k, 28), -300000, 'OWNER TRANSFER', mon(k, 28) <= today && je(mon(k, 28), "Owner's draw", [['3200', 300000], ['1000', -300000]], 'bank') || null);
  }
  // money that arrived and nobody booked yet: the bank screen recognizes the invoice
  const wait = open.filter(Boolean)[0];
  if (wait) see(addDays(today, -2) > wait.date ? addDays(today, -2) : today, wait.total, `${wait.contact_name.toUpperCase()} PAYMENT ${wait.number}`, null);
  st.push(...stPost(c, post));
  const rows = [];
  for (const [i, [d, a, t, e]] of bank.entries()) rows.push([`bl_${(await sha256(`${c.org.id}|${i}`)).slice(0, 26)}`, d, a, t, payeeKey(t), e || null]);
  st.push(c.db.prepare("INSERT INTO bank_lines (org, id, account, date, amount, description, payee, entry) SELECT ?1, json_extract(value, '$[0]'), '1000', json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]'), json_extract(value, '$[4]'), json_extract(value, '$[5]') FROM json_each(?2)").bind(c.org.id, JSON.stringify(rows)));
  const learned = { 'WEWORK MEMBERSHIP': '6550', 'FIGMA MONTHLY RENEWAL': '6600', 'ADOBE CREATIVE CLOUD': '6600', 'GUSTO PAYROLL': '6500', 'CON EDISON UTILITY': '6750', 'BLUE BOTTLE COFFEE': '6400', 'HISCOX INSURANCE': '6250', 'MONTHLY SERVICE FEE': '6050' };
  st.push(c.db.prepare("INSERT INTO payees (org, payee, outflow, account) SELECT ?1, json_extract(value, '$[0]'), 1, json_extract(value, '$[1]') FROM json_each(?2)").bind(c.org.id, JSON.stringify(Object.entries(learned).map(([t, a]) => [payeeKey(t), a]))));
  st.push(c.db.prepare('UPDATE orgs SET next_invoice = ? WHERE id = ?').bind(no, c.org.id));
  await c.db.batch(st);
}
