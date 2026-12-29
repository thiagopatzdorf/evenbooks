// Evenbooks in the browser: a thin screen over the same operations the API and MCP expose. Everything that comes from the
// books goes through html`` below, which escapes it.
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
const esc = (v) => (v == null || v === false ? '' : v instanceof Raw ? v.s : Array.isArray(v) ? v.map(esc).join('') : String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`));
const html = (t, ...v) => new Raw(t.reduce((s, x, i) => s + x + (i < v.length ? esc(v[i]) : ''), ''));
const put = (el, h) => { el.innerHTML = esc(h); return el; };
const local = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

const store = { get all() { try { return JSON.parse(localStorage.getItem('evenbooks') || '[]'); } catch { return []; } }, set all(v) { localStorage.setItem('evenbooks', JSON.stringify(v)); } };
// key: what opens the current books, either a key (eb_…) or, for someone signed in with Google, the company id (co_…)
let me = { google: true }, key = null, org = null, role = 'viewer', accounts = [];
async function op(name, args = {}, k = key) {
  let r, b;
  try { r = await fetch(`/api/v1/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(!k ? {} : k.startsWith('eb_') ? { authorization: `Bearer ${k}` } : { 'x-evenbooks-company': k }) }, body: JSON.stringify(args) }); b = await r.json(); } catch { throw Object.assign(new Error('Could not reach the server. Check the connection and try again.'), { code: 'network' }); }
  if (b.error === 'session') { me = { google: true }; if (k === key) key = null; }
  if (!r.ok) throw Object.assign(new Error(b.message ? b.message[0].toUpperCase() + b.message.slice(1) : 'Something failed'), { code: b.error, body: b });
  return b;
}
let timer; const toast = (m, bad) => { const t = $('#toast'); t.textContent = m; t.className = bad ? 'on err' : 'on'; clearTimeout(timer); timer = setTimeout(() => { t.className = ''; }, bad ? 7000 : 3200); };

const money = (s, sign = false) => { if (s == null) return ''; const neg = s[0] === '-', [i, d] = s.replace('-', '').split('.'); const n = i.replace(/\B(?=(\d{3})+$)/g, ',') + (d ? `.${d}` : ''); return (neg ? '−' : sign ? '+' : '') + n; };
const cur = () => { try { return (0).toLocaleString('en-US', { style: 'currency', currency: org.currency, minimumFractionDigits: 0, maximumFractionDigits: 0 }).replace(/[\d\s]/g, ''); } catch { return ''; } };
const big = (s) => (s[0] === '-' ? `−${cur()}${money(s.slice(1))}` : cur() + money(s));
const day = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const rid = () => crypto.randomUUID();
const canWrite = () => role !== 'viewer';
const accOpts = (test, pick, blank) => html`${blank ? html`<option value="">${blank}</option>` : ''}${accounts.filter((a) => !a.archived && test(a)).map((a) => html`<option value="${a.code}" ${a.code === pick ? new Raw('selected') : ''}>${a.code} ${a.name}</option>`)}`;
const isBank = (a) => a.detail === 'bank' || a.detail === 'credit_card', manual = (a) => !['receivable', 'payable', 'tax'].includes(a.detail);
const head = (t, acts = '') => html`<header><h1>${t}</h1><div class="acts">${acts}</div></header>`;
const more = (c) => (c ? html`<p><button class="alt" data-act="more" data-cursor="${c}">Show more</button></p>` : '');
const label = { open: 'Open', partial: 'Partly paid', paid: 'Paid', overdue: 'Overdue', void: 'Void' };

const PAGES = {
  async home() {
    const o = await op('overview'), todo = o.banks.filter((b) => b.to_review);
    const F = (d, what, href) => html`<a href="${href}"><span>${what}</span><b>${big(d.total)}</b><span class="${d.overdue ? 'bad' : ''}">${d.overdue ? `${d.overdue} overdue, ${money(d.overdue_total)}` : d.open ? `${d.open} open, none late` : 'Nothing open'}</span></a>`;
    return [html`${head(o.company.name, canWrite() && html`<a class="btn" href="#/invoices/new">New invoice</a><a class="btn alt" href="#/bills/new">New bill</a>`)}
      ${byKey() && me.google && role === 'owner' && !org.demo && html`<div class="note"><span>Only a key opens these books. Lose it and they are gone.</span><button class="link" data-act="keep">Keep them in my Google account</button></div>`}
      <div class="figs"><div><span>Cash in bank accounts</span><b>${big(o.cash)}</b></div>${F(o.owed_to_you, 'Owed to you', '#/invoices')}${F(o.you_owe, 'You owe', '#/bills')}</div>
      ${todo.map((b) => html`<div class="note"><span><b>${b.to_review} ${b.to_review === 1 ? 'transaction' : 'transactions'}</b> to review in ${b.name}.</span><a href="#/bank/${b.code}">Review them</a></div>`)}
      <h2>Income and expenses, last 12 months</h2><div class="chart" id="chart"></div>
      <details><summary>See the numbers</summary><div class="tbl"><table><thead><tr><th>Month</th><th class="n">Income</th><th class="n">Expenses</th><th class="n">Net</th></tr></thead><tbody>${o.months.map((m) => html`<tr><td>${m.month}</td><td class="n">${money(m.income)}</td><td class="n">${money(m.expenses)}</td><td class="n">${money(m.net)}</td></tr>`)}</tbody></table></div></details>`, () => chart($('#chart'), o.months)];
  },
  invoices: (id) => docs('invoice', id), bills: (id) => docs('bill', id),
  async bank(code) {
    const banks = accounts.filter((a) => isBank(a) && !a.archived), acc = banks.find((b) => b.code === code) || banks[0];
    if (!acc) return [html`${head('Bank')}<p class="empty">Add an account of type bank under Accounts first.</p>`];
    const l = await op('bank_list', { account: acc.code, limit: 60 });
    const row = (x) => { const s = x.suggestion;
      return html`<tr data-line="${x.id}"><td class="d">${day(x.date)}</td><td>${x.description}</td><td class="n">${money(x.amount, true)}</td><td class="wide">${canWrite() ? html`<div class="sug">${s && s.action !== 'categorize' ? html`<button class="sm" data-act="accept" data-kind="${s.action}" data-ref="${s.document || s.entry}">${s.label}</button>` : ''}<select aria-label="Category for ${x.description}">${accOpts((a) => a.code !== acc.code && !['receivable', 'payable'].includes(a.detail), s?.category, 'Choose a category')}</select><button class="sm ${s && s.action !== 'categorize' ? 'alt' : ''}" data-act="categorize">Book</button><button class="link sm" data-act="linematch" data-amount="${x.amount}">Match</button><button class="link sm" data-act="ignore">Skip</button></div>` : s?.label || ''}</td></tr>`; };
    const sure = l.lines.filter((x) => x.suggestion?.sure).length;
    return [html`${head('Bank', canWrite() && html`<button class="alt" data-act="reconcile" data-acc="${acc.code}">Reconcile</button>`)}
      <div class="bar"><label>Account<select id="bankacc">${banks.map((b) => html`<option value="${b.code}" ${b === acc ? new Raw('selected') : ''}>${b.name}</option>`)}</select></label></div>
      ${canWrite() && html`<div class="drop" id="drop"><span>Drop a statement here: CSV, OFX, QFX or QBO. The same file twice adds nothing.</span><button class="alt" data-act="pickfile">Choose file</button><input type="file" id="file" accept=".csv,.ofx,.qfx,.qbo,.txt" hidden></div>`}
      ${l.lines.length ? html`<header class="bar"><h2>To review</h2>${canWrite() && sure > 1 ? html`<button class="sm" data-act="acceptall">Accept the ${sure} known ones</button>` : ''}</header><div class="tbl"><table class="review"><thead><tr><th>Date</th><th>Description</th><th class="n">Amount</th><th>What is it?</th></tr></thead><tbody>${l.lines.map(row)}</tbody></table></div>${l.next_cursor ? html`<p class="small">More will show up as you clear these.</p>` : ''}` : html`<p class="empty">Nothing to review in ${acc.name}. Import a statement, or reconcile it with the balance your bank shows.</p>`}`, () => {
      $('#bankacc').onchange = (e) => { location.hash = `#/bank/${e.target.value}`; };
      const d = $('#drop'); if (!d) return;
      const take = async (f) => { if (f) await importBank(acc.code, await f.text()); };
      $('#file').onchange = (e) => take(e.target.files[0]);
      d.ondragover = (e) => { e.preventDefault(); d.classList.add('over'); }; d.ondragleave = () => d.classList.remove('over'); d.ondrop = (e) => { e.preventDefault(); d.classList.remove('over'); take(e.dataTransfer.files[0]); };
    }];
  },
  async journal(id) {
    if (id === 'new') return [html`${head('New entry')}<form id="je"><div class="grid"><label>Date<input type="date" name="date" value="${local()}" required></label><label>What happened<input name="memo" maxlength="500"></label></div>
      <div class="lines"><table><thead><tr><th>Account</th><th>Debit</th><th>Credit</th></tr></thead><tbody id="rows">${[0, 1].map(jeRow)}</tbody></table></div><p><button type="button" class="link" data-act="addrow">Add a line</button> <b id="diff"></b></p><button>Post entry</button></form>`, () => { $('#je').oninput = jeSum; $('#je').onsubmit = (e) => { e.preventDefault(); postJe(); }; jeSum(); }];
    if (id) {
      const e = await op('journal_get', { entry: id }), free = !['invoice', 'bill', 'payment'].includes(e.source) && !e.reversed_by && !e.reverses;
      return [html`${head(`Entry #${e.no}`, canWrite() && free && html`<button class="danger" data-act="reverse" data-id="${e.id}">Reverse</button>`)}<p>${day(e.date)}${e.memo ? ` · ${e.memo}` : ''}</p>${e.reversed_by ? html`<p class="note"><span>This entry was reversed.</span><a href="#/journal/${e.reversed_by}">See the reversal</a></p>` : ''}${e.reverses ? html`<p class="note"><span>This entry reverses another.</span><a href="#/journal/${e.reverses}">See the original</a></p>` : ''}
        <div class="tbl"><table><thead><tr><th>Account</th><th class="n">Debit</th><th class="n">Credit</th></tr></thead><tbody>${e.lines.map((l) => html`<tr><td><a href="#/reports/ledger/${l.account}">${l.account} ${l.name}</a>${l.memo ? html`<br><span class="small">${l.memo}</span>` : ''}</td><td class="n">${money(l.debit)}</td><td class="n">${money(l.credit)}</td></tr>`)}</tbody></table></div><p class="small">Posted by ${e.posted_by} on ${new Date(e.posted_at).toLocaleString('en-US')}.${['invoice', 'bill'].includes(e.source) ? html` <a href="#/${e.source}s/${e.ref}">Open the ${e.source}</a>` : ''}</p>`];
    }
    const l = await op('journal_list'), rows = (r) => r.map((e) => html`<tr data-go="#/journal/${e.id}"><td><a href="#/journal/${e.id}">${e.no}</a></td><td class="hide-s d">${day(e.date)}</td><td>${e.memo || e.source}</td><td class="n">${money(e.total)}</td><td class="hide-s">${e.posted_by}</td></tr>`);
    return [html`${head('Journal', canWrite() && html`<a class="btn" href="#/journal/new">New entry</a>`)}${l.entries.length ? html`<div class="tbl"><table><thead><tr><th>No.</th><th class="hide-s">Date</th><th>Description</th><th class="n">Amount</th><th class="hide-s">Posted by</th></tr></thead><tbody id="list">${rows(l.entries)}</tbody></table></div>${more(l.next_cursor)}` : html`<p class="empty">No entries yet. Invoices, bills and bank transactions land here by themselves; you can also post one by hand.</p>`}`, () => pager('journal_list', {}, (r) => rows(r.entries))];
  },
  reports,
  async accounts() {
    const t = await op('report_trial_balance'), at = new Map(t.accounts.map((a) => [a.account, a]));
    return [html`${head('Accounts', canWrite() && html`<button data-act="newacc">New account</button>`)}<div class="tbl"><table><thead><tr><th>Code</th><th>Name</th><th class="n">Balance</th></tr></thead><tbody>${['asset', 'liability', 'equity', 'income', 'expense'].map((ty) => html`<tr class="h"><td colspan="3">${{ asset: 'Assets', liability: 'Liabilities', equity: 'Equity', income: 'Income', expense: 'Expenses' }[ty]}</td></tr>${accounts.filter((a) => a.type === ty && !a.archived).map((a) => { const x = at.get(a.code), v = x ? x.debit || `-${x.credit}` : null, f = v && ['liability', 'equity', 'income'].includes(ty) ? (v[0] === '-' ? v.slice(1) : `-${v}`) : v; return html`<tr data-go="#/reports/ledger/${a.code}"><td><a href="#/reports/ledger/${a.code}">${a.code}</a></td><td>${a.name}</td><td class="n">${money(f)}</td></tr>`; })}`)}</tbody></table></div>`];
  },
  async settings() {
    const own = role === 'owner', [c, tax, keys, people] = await Promise.all([op('company_get'), op('tax_list'), own ? op('key_list') : { keys: [] }, own && me.google ? op('person_list') : { people: [] }]), can = { owner: 'does everything', writer: 'reads and posts', viewer: 'only reads' };
    return [html`${head('Settings')}
      ${own && me.google && html`<section class="sec"><h2>People</h2><p>They sign in with their own Google account and the books are there.</p>${people.people.length ? html`<div class="tbl"><table><tbody>${people.people.map((p) => html`<tr><td>${p.name || p.email}${p.name ? html`<br><span class="small">${p.email}</span>` : ''}</td><td>${can[p.role]}${p.signed_in ? '' : html`<br><span class="small">Has not signed in yet</span>`}</td><td class="n">${p.you ? 'you' : html`<button class="link" data-act="unperson" data-id="${p.id}" data-name="${p.name || p.email}">Remove</button>`}</td></tr>`)}</tbody></table></div>` : ''}<p><button class="alt" data-act="newperson">Add a person</button></p></section>`}
      ${own && html`<section class="sec"><h2>${me.google ? 'Keys for agents' : 'Who has access'}</h2><p>One key per ${me.google ? '' : 'person or '}agent. A viewer only reads, a writer posts, an owner does everything.</p><div class="tbl"><table><tbody>${keys.keys.map((k) => html`<tr><td>${k.name}</td><td>${k.role}</td><td class="n">${k.this_one ? 'this browser' : html`<button class="link" data-act="revoke" data-id="${k.id}" data-name="${k.name}">Revoke</button>`}</td></tr>`)}</tbody></table></div><p><button class="alt" data-act="newkey">Create a key</button></p></section>`}
      <section class="sec"><h2>Connect an AI agent</h2><p>MCP address: <code>${location.origin}/mcp</code>, with the key as a bearer token. For an app that only takes an address, use <code>${location.origin}/mcp/your_key</code> and treat it as a password.</p></section>
      ${own && html`<section class="sec"><h2>Lock the books</h2><p>Nothing can be posted on or before this date. Do it after you close a month or file taxes.</p><form id="lock" class="bar"><label>Locked through<input type="date" name="d" value="${c.company.locked_through || ''}"></label><button class="alt">Save</button></form></section>`}
      <section class="sec"><h2>Taxes</h2>${tax.taxes.length ? html`<div class="tbl"><table><tbody>${tax.taxes.map((t) => html`<tr><td>${t.code}</td><td>${t.name}</td><td class="n">${t.percent}%</td></tr>`)}</tbody></table></div>` : html`<p>No tax rates yet.</p>`}${canWrite() && html`<p><button class="alt" data-act="newtax">Add a rate</button></p>`}</section>
      ${own && html`<section class="sec"><h2>Bring your history</h2><p>In QuickBooks, open Reports, Journal, choose all dates and export to CSV (if it gives you Excel, save it as CSV). In Xero, export the Journal report. You will see what comes in before anything is saved.</p><button class="alt" data-act="pickjournal">Choose the CSV</button><input type="file" id="jfile" accept=".csv,.txt" hidden></section>`}
      <section class="sec"><h2>Take everything out</h2><p>Plain CSV. The journal file can be imported back into Evenbooks.</p><div class="acts">${['journal', 'documents', 'bank_lines', 'accounts', 'contacts'].map((w) => html`<button class="alt sm" data-act="export" data-what="${w}">${{ journal: 'Journal', documents: 'Invoices and bills', bank_lines: 'Bank lines', accounts: 'Accounts', contacts: 'Contacts' }[w]}</button>`)}</div></section>
      <section class="sec"><h2>Check the books</h2><p>Adds up every line again from zero and compares with the reports.</p><button class="alt" data-act="integrity">Run the check</button></section>
      <section class="sec"><h2>${byKey() ? 'This browser' : 'Your account'}</h2><p>${byKey() ? 'The key is saved here so you do not have to paste it again.' : `Signed in as ${me.person?.email}.`}</p><div class="acts"><button class="alt" data-act="signin">Switch company</button>${byKey() ? html`${own && me.google ? html`<button class="alt" data-act="keep">Keep these books in my Google account</button>` : ''}<button class="alt" data-act="showkey">Show my key</button><button class="alt" data-act="leave">Forget it on this browser</button>` : html`<button class="alt" data-act="out">Sign out</button>`}${own && html`<button class="danger" data-act="wipe">Delete the company</button>`}</div></section>`, () => {
      const f = $('#lock'); if (f) f.onsubmit = (e) => { e.preventDefault(); act(async () => { await op('company_update', { locked_through: f.d.value }); toast(f.d.value ? `Locked through ${day(f.d.value)}` : 'Books unlocked'); }); };
      const j = $('#jfile'); if (j) j.onchange = async () => { const t = await j.files[0].text(); j.value = ''; act(() => importJournal(t)); };
    }];
  },
};

async function docs(kind, id) {
  const inv = kind === 'invoice', Name = inv ? 'Invoice' : 'Bill', many = inv ? 'invoices' : 'bills';
  if (id === 'new') {
    const [ks, tx] = await Promise.all([op('contact_list', { limit: 200 }), op('tax_list')]);
    taxes = tx.taxes; kindNow = kind;
    return [html`${head(`New ${kind}`)}<form id="doc"><datalist id="ks">${ks.contacts.map((k) => html`<option value="${k.name}">`)}</datalist><div class="grid"><label>${inv ? 'Customer' : 'Vendor'}<input name="contact" list="ks" required maxlength="160" placeholder="Pick one or type a new name"></label><label>${inv ? 'Number' : 'Vendor’s number'}<input name="number" maxlength="40" ${inv ? new Raw('placeholder="Next in sequence"') : new Raw('required')}></label><label>Date<input type="date" name="date" value="${local()}" required></label><label>Due<input type="date" name="due"></label></div>
      <div class="lines"><table><thead><tr><th>Description</th><th>Quantity</th><th>Price</th><th>Account</th>${taxes.length ? html`<th>Tax</th>` : ''}</tr></thead><tbody id="rows">${docRow()}</tbody></table></div><p><button type="button" class="link" data-act="addrow">Add a line</button></p><label>Note<textarea name="memo" maxlength="1000"></textarea></label><p><button>${inv ? 'Issue invoice' : 'Record bill'}</button></p></form>`, () => {
      const req = rid(); $('#doc').onsubmit = (e) => { e.preventDefault(); const f = e.target; act(async () => {
        const lines = $$('#rows tr').map((r) => ({ description: $('[name=description]', r).value, quantity: $('[name=quantity]', r).value || '1', price: $('[name=price]', r).value.replace(/,/g, ''), account: $('[name=account]', r).value, ...($('[name=tax]', r)?.value ? { tax: $('[name=tax]', r).value } : {}) }));
        const d = await op(`${kind}_create`, { contact: f.contact.value, date: f.date.value, lines, ...(f.due.value ? { due: f.due.value } : {}), ...(f.number.value ? { number: f.number.value } : {}), ...(f.memo.value ? { memo: f.memo.value } : {}), request_id: `${req}:${JSON.stringify(lines).length}` });
        location.hash = `#/${many}/${d.id}`; toast(`${Name} ${d.number} booked`); }, f); }; }];
  }
  if (id) {
    const d = await op('document_get', { id });
    return [html`${head(`${Name} ${d.number}`, html`<button class="alt" data-act="print">Print or save PDF</button>${canWrite() && !['paid', 'void'].includes(d.status) ? html`<button data-act="pay" data-id="${d.id}" data-left="${d.balance}">Record payment</button>` : ''}${canWrite() && d.status !== 'void' && /^0(\.0+)?$/.test(d.paid) ? html`<button class="danger" data-act="void" data-id="${d.id}">Void</button>` : ''}`)}
      <div class="paper"><div class="two"><div><span class="small">${inv ? 'From' : 'Vendor'}</span><br><b>${inv ? org.name : d.contact}</b></div><div><span class="small">${inv ? 'Bill to' : 'Billed to'}</span><br><b>${inv ? d.contact : org.name}</b>${inv && d.contact_address ? html`<br><span class="pre">${d.contact_address}</span>` : ''}</div><div><span class="small">Issued</span><br>${day(d.date)}<br><span class="small">Due</span><br>${day(d.due)}</div><div><span class="small">Status</span><br><span class="st ${d.status}">${label[d.status]}</span></div></div>
      <div class="tbl"><table><thead><tr><th>Description</th><th class="n">Qty</th><th class="n">Price</th><th class="n">Amount</th></tr></thead><tbody>${d.lines.map((l) => html`<tr><td>${l.description}${l.tax ? html` <span class="small">+ ${l.tax}</span>` : ''}</td><td class="n">${l.quantity}</td><td class="n">${money(l.price)}</td><td class="n">${money(l.amount)}</td></tr>`)}${d.tax !== d.total && Number(d.tax) ? html`<tr><td colspan="3">Tax</td><td class="n">${money(d.tax)}</td></tr>` : ''}<tr class="sum"><td colspan="3">Total, ${d.currency}</td><td class="n"><span>${money(d.total)}</span></td></tr>${d.status !== 'void' && Number(d.paid) ? html`<tr class="sub"><td colspan="3">Still owed</td><td class="n">${money(d.balance)}</td></tr>` : ''}</tbody></table></div>${d.memo ? html`<p class="pre">${d.memo}</p>` : ''}
      <div class="noprint">${d.payments.length ? html`<h2 style="margin-top:28px">Payments</h2><div class="tbl"><table><tbody>${d.payments.map((p) => html`<tr><td>${day(p.date)}</td><td class="n">${money(p.amount)}</td><td class="n">${p.void ? html`<span class="st void">Void</span>` : canWrite() ? html`<button class="link" data-act="unpay" data-id="${p.id}">Undo</button>` : ''}</td></tr>`)}</tbody></table></div>` : ''}<p class="small"><a href="#/journal/${d.entry}">See the journal entry</a></p></div></div>`];
  }
  const l = await op('document_list', { kind }), rows = (r) => r.map((d) => html`<tr data-go="#/${many}/${d.id}"><td><a href="#/${many}/${d.id}">${d.number}</a></td><td>${d.contact}</td><td class="hide-s d">${day(d.due)}</td><td><span class="st ${d.status}">${label[d.status]}</span></td><td class="n">${money(d.total)}</td></tr>`);
  return [html`${head(inv ? 'Invoices' : 'Bills', canWrite() && html`<a class="btn" href="#/${many}/new">New ${kind}</a>`)}${l.documents.length ? html`<div class="tbl"><table><thead><tr><th>No.</th><th>${inv ? 'Customer' : 'Vendor'}</th><th class="hide-s">Due</th><th>Status</th><th class="n">Total</th></tr></thead><tbody id="list">${rows(l.documents)}</tbody></table></div>${more(l.next_cursor)}` : html`<p class="empty">${inv ? 'No invoices yet. Issue one and it is booked as income at once; when the money shows up on a bank statement, Evenbooks recognizes it.' : 'No bills yet. Record what vendors charge you and see what is due before it is late.'}</p>`}`, () => pager('document_list', { kind }, (r) => rows(r.documents))];
}
let taxes = [], kindNow = 'invoice';
const docRow = () => html`<tr><td class="wide"><input name="description" required maxlength="500" aria-label="Description" placeholder="Description"></td><td><input name="quantity" value="1" inputmode="decimal" aria-label="Quantity"></td><td><input name="price" required inputmode="decimal" aria-label="Unit price" placeholder="0.00"></td><td class="wide"><select name="account" aria-label="Account">${accOpts((a) => a.type === (kindNow === 'invoice' ? 'income' : 'expense') || (kindNow === 'bill' && a.detail === 'fixed'), kindNow === 'invoice' ? '4000' : '6900')}</select></td>${taxes.length ? html`<td><select name="tax" aria-label="Tax"><option value="">No tax</option>${taxes.map((t) => html`<option value="${t.code}">${t.code} ${t.percent}%</option>`)}</select></td>` : ''}</tr>`;
const jeRow = () => html`<tr><td class="wide"><select name="account" aria-label="Account" required>${accOpts(() => true, null, 'Choose an account')}</select></td><td><input name="debit" inputmode="decimal" aria-label="Debit" placeholder="Debit"></td><td><input name="credit" inputmode="decimal" aria-label="Credit" placeholder="Credit"></td></tr>`;
// sums as integers, as the server does
const units = (s) => { const m = String(s).replace(/,/g, '').trim().match(/^(\d{1,12})?(?:\.(\d{0,4}))?$/); return m && (m[1] || m[2]) ? Number((m[1] || '0') + (m[2] || '').padEnd(4, '0')) : s.trim() ? NaN : 0; };
const show = (n) => money((n / 10000).toFixed(2));
const jeSum = () => { let d = 0; $$('#rows tr').forEach((r) => { d += units($('[name=debit]', r).value) - units($('[name=credit]', r).value); }); const e = $('#diff'); e.textContent = Number.isNaN(d) ? 'Use plain numbers, like 120.50' : d ? `Off by ${show(Math.abs(d))}: ${d > 0 ? 'credits' : 'debits'} are short` : 'Balanced'; e.className = d || Number.isNaN(d) ? 'bad' : 'st paid'; };
let jeReq = rid();
const postJe = () => act(async () => { const f = $('#je'), g = (r, n) => $(`[name=${n}]`, r).value.replace(/,/g, '').trim(), lines = $$('#rows tr').filter((r) => g(r, 'debit') || g(r, 'credit')).map((r) => ({ account: g(r, 'account'), ...(g(r, 'debit') ? { debit: g(r, 'debit') } : { credit: g(r, 'credit') }) }));
  const e = await op('journal_post', { date: f.date.value, lines, ...(f.memo.value ? { memo: f.memo.value } : {}), request_id: jeReq }); jeReq = rid(); location.hash = `#/journal/${e.id}`; toast(`Entry #${e.no} posted`); }, $('#je'));

const REP = { pnl: 'Profit and loss', balance: 'Balance sheet', trial: 'Trial balance', receivable: 'Who owes you', payable: 'Who you owe', tax: 'Tax', ledger: 'Account ledger' };
const repState = {};
async function reports(which = 'pnl', sub) {
  if (!REP[which]) which = 'pnl';
  const s = repState, ranged = ['pnl', 'tax', 'ledger'].includes(which), dated = ['balance', 'trial'].includes(which), sp = { ...(s.from ? { from: s.from } : {}), ...(s.to ? { to: s.to } : {}) }, dt = s.to ? { date: s.to } : {};
  let r, body;
  const sec = (t, x, prev) => html`<tr class="h"><td colspan="${prev ? 3 : 2}">${t}</td></tr>${x.accounts.map((a) => html`<tr class="in"><td>${a.account ? html`<a href="#/reports/ledger/${a.account}">${a.name}</a>` : a.name}</td><td class="n">${money(a.amount)}</td>${prev ? html`<td class="n">${money(a.previous)}</td>` : ''}</tr>`)}<tr class="sub"><td>Total ${t.toLowerCase()}</td><td class="n">${money(x.total)}</td>${prev ? html`<td class="n">${money(x.previous_total)}</td>` : ''}</tr>`;
  if (which === 'pnl') { r = await op('report_profit_and_loss', { ...sp, compare: s.compare || 'none' }); const p = r.previous; body = html`<table>${p ? html`<thead><tr><th></th><th class="n">This period</th><th class="n">${p.from} to ${p.to}</th></tr></thead>` : ''}<tbody>${sec('Income', r.income, p)}${r.cost_of_goods_sold.accounts.length ? html`${sec('Cost of goods sold', r.cost_of_goods_sold, p)}<tr class="sub"><td>Gross profit</td><td class="n">${money(r.gross_profit)}</td>${p ? html`<td class="n">${money(r.previous_gross_profit)}</td>` : ''}</tr>` : ''}${sec('Expenses', r.expenses, p)}<tr class="sum"><td>Net income</td><td class="n"><span>${money(r.net_income)}</span></td>${p ? html`<td class="n"><span>${money(r.previous_net_income)}</span></td>` : ''}</tr></tbody></table>`; }
  if (which === 'balance') { r = await op('report_balance_sheet', dt); body = html`<table><tbody>${sec('Assets', r.assets)}${sec('Liabilities', r.liabilities)}${sec('Equity', r.equity)}<tr class="sum"><td>Liabilities and equity</td><td class="n"><span>${money(r.liabilities_and_equity)}</span></td></tr></tbody></table>`; }
  if (which === 'trial') { r = await op('report_trial_balance', dt); body = html`<table><thead><tr><th>Account</th><th class="n">Debit</th><th class="n">Credit</th></tr></thead><tbody>${r.accounts.map((a) => html`<tr><td><a href="#/reports/ledger/${a.account}">${a.account} ${a.name}</a></td><td class="n">${money(a.debit)}</td><td class="n">${money(a.credit)}</td></tr>`)}<tr class="sum"><td>Total</td><td class="n"><span>${money(r.total_debit)}</span></td><td class="n"><span>${money(r.total_credit)}</span></td></tr></tbody></table>`; }
  if (which === 'receivable' || which === 'payable') { r = await op('report_aging', { kind: which === 'receivable' ? 'invoice' : 'bill' }); const c = ['current', '1_30', '31_60', '61_90', 'over_90', 'total']; body = html`<table><thead><tr><th>Name</th>${['Not due', '1–30 days', '31–60', '61–90', 'Over 90', 'Total'].map((x) => html`<th class="n">${x}</th>`)}</tr></thead><tbody>${r.contacts.map((k) => html`<tr><td>${k.contact}</td>${c.map((x) => html`<td class="n">${/^0(\.0+)?$/.test(k[x]) ? '' : money(k[x])}</td>`)}</tr>`)}<tr class="sum"><td>Total</td>${c.map((x) => html`<td class="n"><span>${money(r.total[x])}</span></td>`)}</tr></tbody></table>${Number(r.not_in_documents) ? html`<p class="small">The ledger account also holds ${money(r.not_in_documents)} that is not tied to a document (imported history or manual entries).</p>` : ''}`; }
  if (which === 'tax') { r = await op('report_tax', sp); body = r.taxes.length ? html`<table><thead><tr><th>Tax</th><th class="n">Sales</th><th class="n">Collected</th><th class="n">Purchases</th><th class="n">To claim back</th></tr></thead><tbody>${r.taxes.map((t) => html`<tr><td>${t.name} ${t.percent}%</td><td class="n">${money(t.sales)}</td><td class="n">${money(t.collected)}</td><td class="n">${money(t.purchases)}</td><td class="n">${money(t.recoverable)}</td></tr>`)}<tr class="sum"><td colspan="4">Net tax</td><td class="n"><span>${money(r.net_tax)}</span></td></tr></tbody></table>` : html`<p class="empty">No document with tax in this period.</p>`; }
  if (which === 'ledger') { sub ||= '1000'; r = await op('report_ledger', { account: sub, ...sp, limit: 200 }); const rows = (x) => x.lines.map((l) => html`<tr data-go="#/journal/${l.entry}"><td class="hide-s">${l.date}</td><td><a href="#/journal/${l.entry}">${l.memo || `#${l.no}`}</a></td><td class="n">${l.debit ? money(l.debit) : `−${money(l.credit)}`}</td><td class="n">${money(l.balance)}</td></tr>`); s.rows = rows; body = html`<h2>${r.account} ${r.name}</h2><table><thead><tr><th class="hide-s">Date</th><th>Description</th><th class="n">Movement</th><th class="n">Balance</th></tr></thead><tbody id="list"><tr class="sub"><td class="hide-s"></td><td>Opening balance</td><td></td><td class="n">${money(r.opening_balance)}</td></tr>${rows(r)}</tbody></table>${more(r.next_cursor)}`; }
  return [html`${head('Reports', html`<button class="alt" data-act="print">Print or save PDF</button>`)}<div class="bar"><label>Report<select id="rep">${Object.entries(REP).map(([k, v]) => html`<option value="${k}" ${k === which ? new Raw('selected') : ''}>${v}</option>`)}</select></label>${ranged ? html`<label>From<input type="date" id="rf" value="${r.from}"></label>` : ''}${ranged || dated ? html`<label>${ranged ? 'To' : 'On'}<input type="date" id="rt" value="${r.to || r.date}"></label>` : ''}${which === 'pnl' ? html`<label>Compare with<select id="rc">${[['none', 'Nothing'], ['previous_period', 'Period before'], ['previous_year', 'Last year']].map(([k, v]) => html`<option value="${k}" ${k === (s.compare || 'none') ? new Raw('selected') : ''}>${v}</option>`)}</select></label>` : ''}</div><p class="small">${org.name}, ${REP[which].toLowerCase()}${ranged ? `, ${day(r.from)} to ${day(r.to)}` : dated ? `, ${day(r.date)}` : ''}. Accrual basis, ${org.currency}.</p><div class="tbl paper">${body}</div>`, () => {
    $('#rep').onchange = (e) => { location.hash = `#/reports/${e.target.value}`; };
    for (const [id, k] of [['#rf', 'from'], ['#rt', 'to'], ['#rc', 'compare']]) if ($(id)) $(id).onchange = (e) => { s[k] = e.target.value; render(); };
    if (which === 'ledger') pager('report_ledger', { account: sub, ...sp, limit: 200 }, (x) => s.rows(x));
  }];
}
let page = null; const pager = (name, args, rows) => { page = { name, args, rows }; };

function chart(el, months) {
  const draw = () => {
    const W = el.clientWidth || 600, H = 220, L = 52, B = 24, T = 10, max = Math.max(1, ...months.flatMap((m) => [Number(m.income), Number(m.expenses)])), mag = 10 ** Math.floor(Math.log10(max)), step = [0.25, 0.5, 1, 2, 5].map((k) => k * mag).find((s) => max / s <= 4) || mag * 5, top = Math.ceil(max / step) * step, y = (v) => T + (H - T - B) * (1 - v / top), slot = (W - L) / 12, bw = Math.min(20, (slot - 8) / 2);
    const bar = (x, v, c) => { const h = y(0) - y(Math.max(0, v)), r = Math.min(4, h, bw / 2); return h < 0.5 ? '' : html`<path fill="var(--${c})" d="M${x} ${y(0)}v${-(h - r)}q0 ${-r} ${r} ${-r}h${bw - 2 * r}q${r} 0 ${r} ${r}v${h - r}z"/>`; };
    const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step), k = (v) => (v >= 1e6 ? `${v / 1e6}m` : v >= 1e3 ? `${v / 1e3}k` : v);
    put(el, html`<div class="key"><span><i style="background:var(--in)"></i>Income</span><span><i style="background:var(--out)"></i>Expenses</span></div><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Income and expenses by month; the numbers are in the table below">${ticks.map((v) => html`<line x1="${L}" x2="${W}" y1="${y(v)}" y2="${y(v)}" stroke="var(--rule)"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${k(v)}</text>`)}${months.map((m, i) => { const x = L + slot * i + (slot - 2 * bw - 2) / 2; return html`${bar(x, Number(m.income), 'in')}${bar(x + bw + 2, Number(m.expenses), 'out')}${slot > 34 || i % 2 ? html`<text x="${L + slot * (i + 0.5)}" y="${H - 6}" text-anchor="middle">${new Date(`${m.month}-15T12:00`).toLocaleDateString('en-US', { month: 'short' })}</text>` : ''}<rect data-i="${i}" x="${L + slot * i}" y="0" width="${slot}" height="${H}" fill="transparent"/>`; })}</svg><div class="tip" hidden></div>`);
    const tip = $('.tip', el);
    el.onpointermove = (e) => { const i = e.target.dataset?.i; if (i == null) { tip.hidden = true; return; } const m = months[i]; put(tip, html`<b>${m.month}</b><br>Income ${money(m.income)}<br>Expenses ${money(m.expenses)}<br>Net ${money(m.net)}`); tip.hidden = false; tip.style.left = `${Math.min(W - tip.offsetWidth, Math.max(0, L + slot * (Number(i) + 0.5) - tip.offsetWidth / 2))}px`; tip.style.top = '30px'; };
    el.onpointerleave = () => { tip.hidden = true; };
  };
  draw(); let w = el.clientWidth; new ResizeObserver(() => { if (el.isConnected && el.clientWidth !== w) { w = el.clientWidth; draw(); } }).observe(el);
}

const dlg = $('#dlg');
/** A small form in a dialog. Resolves with the values, or null when closed. */
function ask(title, body, ok = 'Save', danger = false) {
  return new Promise((done) => {
    put(dlg, html`<form method="dialog"><h2>${title}</h2>${body}<div class="acts"><button value="ok" class="${danger ? 'danger' : ''}">${ok}</button><button type="button" class="alt" id="dno">Cancel</button></div></form>`);
    dlg.returnValue = ''; $('#dno').onclick = () => dlg.close(); dlg.onclose = () => done(dlg.returnValue === 'ok' ? Object.fromEntries(new FormData($('form', dlg))) : null); dlg.showModal();
  });
}
async function act(f, form) {
  const b = form ? $('button:not([type=button])', form) : null; if (b) b.disabled = true;
  try { return await f(); } catch (e) { toast(e.message, true); return undefined; } finally { if (b) b.disabled = false; }
}
const saveText = (name, t, type = 'text/csv') => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([t], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); };
const showKey = (k, name, text) => ask(name, html`<p>${text}</p><code class="key1">${k}</code>`, 'Download the key').then((v) => { if (v) saveText('evenbooks-key.txt', `${name}\n${location.origin}\n${k}\n`, 'text/plain'); });

async function importBank(account, content, date_format) {
  try { const r = await op('bank_import', { account, content, ...(date_format ? { date_format } : {}) }); toast(`${r.added} new, ${r.already_there} already here`); render(); } catch (e) {
    if (e.code !== 'date_format') return toast(e.message, true);
    const v = await ask('How does this bank write dates?', html`<p>Dates like 03/04 can be read two ways.</p><label>Format<select name="f"><option value="mdy">Month / day (March 4)</option><option value="dmy">Day / month (3 April)</option></select></label>`, 'Import'); if (v) return importBank(account, content, v.f);
  } return undefined;
}
async function importJournal(content, x = {}) {
  let p; try { p = await op('import_journal', { content, ...x }); } catch (e) { if (e.code !== 'date_format') throw e; const v = await ask('How are the dates written?', html`<label>Format<select name="f"><option value="mdy">Month / day</option><option value="dmy">Day / month</option></select></label>`, 'Continue'); return v && importJournal(content, { ...x, date_format: v.f }); }
  if (p.errors.length) return ask('These transactions do not balance', html`<p>Nothing was saved. Fix them in the file and send it again.</p><ul>${p.errors.slice(0, 12).map((e) => html`<li>Line ${e.line}: ${e.message}</li>`)}</ul>`, 'Close');
  const T = [['asset/bank', 'Bank account'], ['asset', 'Asset'], ['asset/fixed', 'Fixed asset'], ['liability/credit_card', 'Credit card'], ['liability', 'Liability'], ['equity', 'Equity'], ['income', 'Income'], ['expense/cogs', 'Cost of goods sold'], ['expense', 'Expense']];
  const v = await ask(`${p.transactions} transactions, ${p.from} to ${p.to}`, html`<p>They balance. ${p.new_accounts.length ? 'Check the type of each new account: it was guessed from the name.' : 'Every account already exists.'}</p>${p.new_accounts.map((a, i) => html`<label>${a.name}<select name="t${i}">${T.map(([k, n]) => html`<option value="${k}" ${k === a.type + (a.detail ? `/${a.detail}` : '') ? new Raw('selected') : ''}>${n}</option>`)}</select></label>`)}`, 'Import');
  if (!v) return undefined;
  await op('import_journal', { content, ...x, dry_run: false, account_types: Object.fromEntries(p.new_accounts.map((a, i) => [a.name, v[`t${i}`]])) });
  await enter(key); toast(`${p.transactions} transactions imported`); location.hash = '#/reports/trial'; return undefined;
}

const ACTS = {
  demo: async () => { toast('Setting up a sample company…'); await opened(await op('company_create', { demo: true }, me.person ? 'new' : null)); },
  google: () => { sessionStorage.setItem('after', 'in'); location.href = '/auth/google'; },
  out: async () => { await fetch('/auth/out', { method: 'POST' }); me = { google: true }; key = null; location.hash = ''; render(); toast('Signed out'); },
  startkey: async () => { const v = await ask('Start your books', html`<label>Company name<input name="name" required maxlength="120"></label><label>Currency<input name="currency" value="USD" pattern="[A-Za-z]{3}" required maxlength="3"></label><label>Fiscal year starts in<select name="m">${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'].map((m, i) => html`<option value="${i + 1}">${m}</option>`)}</select></label>`, 'Create'); if (!v) return; const r = await op('company_create', { name: v.name, currency: v.currency, fiscal_year_start_month: Number(v.m) }, me.person ? 'new' : null); await opened(r); if (r.key) await showKey(r.key, `Your key to ${r.company.name}`, 'Save this key now. It is the only way into these books from another browser, and nobody can recover it for you.'); },
  signin: async () => {
    const mine = me.companies || [], saved = store.all, first = me.person && !mine.length && !saved.length;
    if (first) return ACTS.startkey();
    if (me.person && !org && mine.length === 1 && !saved.length) { await enter(mine[0].id); location.hash = '#/home'; return undefined; }
    const v = await ask('Open books', html`${mine.length || saved.length ? html`<label>Company<select name="k">${mine.map((c) => html`<option value="${c.id}" ${c.id === key ? new Raw('selected') : ''}>${c.name}</option>`)}${saved.map((x) => html`<option value="${x.key}" ${x.key === key ? new Raw('selected') : ''}>${x.name} (key on this browser)</option>`)}${me.person ? html`<option value="new">Start a new company</option>` : ''}</select></label>` : ''}<label>${mine.length || saved.length ? 'Or paste a key' : 'Key'}<input name="n" type="password" autocomplete="off" placeholder="eb_…"></label>`, 'Open');
    if (!v) return undefined; const k = v.n.trim() || v.k; if (!k) return undefined; if (k === 'new') return ACTS.startkey();
    await enter(k); if (byKey()) remember({ key: k, company: org }); await go('#/home'); return undefined;
  },
  keep: async () => { if (!me.person) { sessionStorage.setItem('after', key); location.href = '/auth/google'; return; } await keep(key); },
  newperson: async () => { const v = await ask('Add a person', html`<label>Email of their Google account<input name="email" type="email" required maxlength="250" autocomplete="off"></label><label>They can<select name="role"><option value="viewer">Read everything</option><option value="writer">Read and post</option><option value="owner">Do everything, including delete</option></select></label><p class="small">No email goes out. Send them ${location.host} yourself.</p>`, 'Add'); if (v) { await op('person_add', v); render(); } },
  unperson: async (b) => { if (await ask(`Remove ${b.dataset.name}?`, html`<p>They lose access at once. What they posted stays.</p>`, 'Remove', true)) { await op('person_remove', { id: b.dataset.id }); render(); } },
  leave: async () => { if (!await ask('Forget the key on this browser?', html`<p>The books stay on the server, but without a copy of the key nobody gets back in.</p>`, 'Forget it', true)) return; store.all = store.all.filter((x) => x.key !== key); key = null; location.hash = ''; render(); },
  showkey: () => showKey(key, `Your key to ${org.name}`, 'Whoever has it can do what you can.'),
  wipe: async () => { const v = await ask('Delete the company?', html`<p>Every entry, invoice and statement goes away for good. Export first. To confirm, type <b>${org.name}</b>.</p><label>Company name<input name="c" autocomplete="off"></label>`, 'Delete everything', true); if (!v) return; await op('company_delete', { confirm: v.c }); store.all = store.all.filter((x) => x.key !== key); await loadMe(); key = null; location.hash = ''; render(); toast('Company deleted'); },
  addrow: () => { const t = document.createElement('tbody'); put(t, $('#je') ? jeRow() : docRow()); $('#rows').append(t.firstElementChild); },
  print: () => window.print(),
  more: async (b) => { const r = await op(page.name, { ...page.args, cursor: b.dataset.cursor }), t = document.createElement('tbody'); put(t, page.rows(r)); $('#list').append(...t.children); if (r.next_cursor) b.dataset.cursor = r.next_cursor; else b.remove(); },
  pay: async (b) => { const v = await ask('Record a payment', html`<label>Amount<input name="a" value="${b.dataset.left}" inputmode="decimal" required></label><label>Date<input type="date" name="d" value="${local()}" required></label><label>Account<select name="c">${accOpts(isBank, '1000')}</select></label><p class="small">This only keeps the books; no money moves.</p>`, 'Record'); if (!v) return; await op('payment_record', { document: b.dataset.id, amount: v.a.replace(/,/g, ''), date: v.d, account: v.c, request_id: rid() }); toast('Payment recorded'); render(); },
  unpay: async (b) => { if (await ask('Undo this payment?', html`<p>A reversing entry is posted and the document is owed again.</p>`, 'Undo payment', true)) { await op('payment_void', { payment: b.dataset.id }); render(); } },
  void: async (b) => { if (await ask('Void this document?', html`<p>A reversing entry is posted. The document stays in the list as void.</p>`, 'Void', true)) { await op('document_void', { id: b.dataset.id }); render(); } },
  reverse: async (b) => { if (await ask('Reverse this entry?', html`<p>An equal and opposite entry is posted. The original stays.</p>`, 'Reverse', true)) { const e = await op('journal_reverse', { entry: b.dataset.id }); location.hash = `#/journal/${e.id}`; } },
  pickfile: () => $('#file').click(), pickjournal: () => $('#jfile').click(),
  accept: async (b) => { await op('bank_match', { line: b.closest('tr').dataset.line, [b.dataset.kind === 'pay' ? 'document' : 'entry']: b.dataset.ref }); gone(b); },
  categorize: async (b) => { const c = $('select', b.closest('tr')).value; if (!c) { toast('Choose a category first', true); return; } await op('bank_categorize', { line: b.closest('tr').dataset.line, category: c }); gone(b); },
  ignore: async (b) => { await op('bank_ignore', { line: b.closest('tr').dataset.line }); gone(b); },
  acceptall: async (b) => { b.disabled = true; const l = (await op('bank_list', { account: $('#bankacc').value, limit: 60 })).lines.filter((x) => x.suggestion?.sure); let n = 0; for (const x of l) { const s = x.suggestion; await (s.action === 'categorize' ? op('bank_categorize', { line: x.id, category: s.category, ...(s.contact ? { contact: s.contact } : {}) }) : op('bank_match', { line: x.id, [s.document ? 'document' : 'entry']: s.document || s.entry })); n++; } toast(`${n} transactions booked`); render(); },
  linematch: async (b) => { const inn = b.dataset.amount[0] !== '-', { documents } = await op('document_list', { kind: inn ? 'invoice' : 'bill', only_open: true, limit: 200 }); if (!documents.length) { toast(`There is no open ${inn ? 'invoice' : 'bill'} to match`, true); return; } const v = await ask(`Which ${inn ? 'invoice' : 'bill'} does it pay?`, html`<label>Open ${inn ? 'invoices' : 'bills'}<select name="d">${documents.map((d) => html`<option value="${d.id}">${d.number} · ${d.contact} · ${money(d.balance)}</option>`)}</select></label>`, 'Match'); if (v) { await op('bank_match', { line: b.closest('tr').dataset.line, document: v.d }); gone(b); } },
  reconcile: async (b) => { const v = await ask('Reconcile', html`<p>Type the closing balance printed on the statement.</p><label>Statement date<input type="date" name="d" value="${local()}" required></label><label>Closing balance<input name="b" inputmode="decimal" required></label>`, 'Compare'); if (!v) return; const r = await op('bank_reconcile', { account: b.dataset.acc, date: v.d, balance: v.b.replace(/,/g, '') }); await ask(r.reconciled ? 'Reconciled' : `Off by ${money(r.difference)}`, html`<table><tbody><tr><td>Statement</td><td class="n">${money(r.statement_balance)}</td></tr><tr><td>Your books</td><td class="n">${money(r.ledger_balance)}</td></tr><tr><td>Booked, not at the bank yet (${r.not_yet_at_the_bank.count})</td><td class="n">${money(r.not_yet_at_the_bank.total)}</td></tr><tr><td>At the bank, still to review (${r.to_review.count})</td><td class="n">${money(r.to_review.total)}</td></tr></tbody></table>${r.not_yet_at_the_bank.entries.slice(0, 8).map((e) => html`<p class="small">${e.date} ${e.memo}: ${money(e.amount)}</p>`)}${r.hint ? html`<p>${r.hint[0].toUpperCase() + r.hint.slice(1)}.</p>` : ''}`, 'Done'); },
  newacc: async () => { const v = await ask('New account', html`<label>Code<input name="code" required maxlength="12" placeholder="6410"></label><label>Name<input name="name" required maxlength="120"></label><label>Type<select name="t">${[['expense', 'Expense'], ['expense/cogs', 'Cost of goods sold'], ['income', 'Income'], ['asset/bank', 'Bank account'], ['liability/credit_card', 'Credit card'], ['asset', 'Other asset'], ['asset/fixed', 'Fixed asset'], ['liability', 'Other liability'], ['equity', 'Equity']].map(([k, n]) => html`<option value="${k}">${n}</option>`)}</select></label>`, 'Add'); if (!v) return; const [type, detail = ''] = v.t.split('/'); await op('account_create', { code: v.code, name: v.name, type, detail }); await enter(key); render(); },
  newtax: async () => { const v = await ask('New tax rate', html`<label>Short code<input name="code" required maxlength="20" placeholder="NY"></label><label>Name<input name="name" maxlength="80"></label><label>Percent<input name="p" inputmode="decimal" required placeholder="8.875"></label><label>On purchases<select name="r"><option value="">It is part of the cost (US sales tax)</option><option value="1">I claim it back (VAT, GST)</option></select></label>`, 'Add'); if (v) { await op('tax_create', { code: v.code, name: v.name || v.code, percent: v.p, recoverable: Boolean(v.r) }); render(); } },
  newkey: async () => { const v = await ask('Create a key', html`<label>Who is it for?<input name="name" required maxlength="80" placeholder="Accountant"></label><label>It can<select name="role"><option value="viewer">Read everything</option><option value="writer">Read and post</option><option value="owner">Do everything, including delete</option></select></label>`, 'Create'); if (!v) return; const r = await op('key_create', v); await showKey(r.key, `Key for ${r.name}`, 'Copy it now: it is shown only once.'); render(); },
  revoke: async (b) => { if (await ask(`Revoke the key of ${b.dataset.name}?`, html`<p>It stops working at once.</p>`, 'Revoke', true)) { await op('key_revoke', { id: b.dataset.id }); render(); } },
  export: async (b) => { let t = '', cursor; do { const r = await op('export', { what: b.dataset.what, ...(cursor ? { cursor } : {}) }); t += r.csv; cursor = r.next_cursor; } while (cursor); saveText(`${org.name.replace(/[^\w]+/g, '-').toLowerCase()}-${b.dataset.what}-${local()}.csv`, t); },
  integrity: async () => { const r = await op('integrity_check'); toast(r.ok ? `${r.entries} entries checked. Everything adds up.` : 'Something does not match. Export your data and report it.', !r.ok); },
};
const gone = (b) => { const r = b.closest('tr'), t = r.parentElement; r.remove(); if (!t.children.length) render(); };
/** Goes to a page and waits until it changed: a page change closes any open dialog, so one opened before it would vanish (the new key did). */
const go = async (h) => { if (location.hash === h) { render(); return; } await new Promise((ok) => { addEventListener('hashchange', ok, { once: true }); location.hash = h; }); };
const byKey = () => Boolean(key?.startsWith('eb_'));
async function loadMe() { try { const r = await fetch('/api/me', { cache: 'no-store' }); if (r.ok) me = await r.json(); } catch { /* offline: the page still opens with a saved key */ } }
/** Straight into a company that was just created, by key or in the account. */
async function opened(r) { if (r.key) remember(r); else await loadMe(); await enter(r.key || r.company.id); await go('#/home'); }
/** Puts books that only a key opened into the Google account of who holds the owner key. */
async function keep(k) {
  const r = await fetch('/api/me/link', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: k }) }), b = await r.json(); if (!r.ok) throw new Error(b.message);
  store.all = store.all.filter((x) => x.key !== k); await loadMe(); await enter(b.company.id); await go('#/home'); toast(`${b.company.name} is in your Google account now`);
}
const remember = (r) => { store.all = [{ key: r.key, name: r.company.name }, ...store.all.filter((x) => x.key !== r.key)].slice(0, 20); };
async function enter(k) { const [c, a] = await Promise.all([op('company_get', {}, k), op('account_list', {}, k)]); key = k; org = c.company; role = c.key.role; accounts = a.accounts; localStorage.setItem('evenbooks-last', k.startsWith('co_') ? k : ''); }

let turn = 0, shown = '';
async function render() {
  const mine = ++turn, m = location.hash.match(/^#\/(\w+)(?:\/([^/]*))?(?:\/([^/]*))?/), inApp = Boolean(m && PAGES[m[1]]);
  if (inApp && !key) { const l = me.companies || [], last = localStorage.getItem('evenbooks-last'), k = (l.find((c) => c.id === last) || (last === '' && store.all[0] ? null : l[0]))?.id || store.all[0]?.key; if (k) try { await enter(k); } catch (e) { if (e.code === 'key') store.all = store.all.filter((x) => x.key !== k); toast(e.message, true); } }
  const on = inApp && key; for (const e of $$('[data-when]')) e.hidden = e.dataset.when !== (me.person ? 'in' : me.google ? 'out' : 'keys'); $('#landing').hidden = on; $('#app').hidden = !on;
  if (!on) { document.title = 'Evenbooks: open-source accounting'; return; }
  const now = m[1], nav = [['home', 'Overview'], ['invoices', 'Invoices'], ['bills', 'Bills'], ['bank', 'Bank'], ['journal', 'Journal'], ['reports', 'Reports'], ['accounts', 'Accounts'], ['settings', 'Settings']];
  if (!$('.side')) put($('#app'), html`<nav class="side" aria-label="Main"></nav><main tabindex="-1"></main>`);
  put($('.side'), html`<a class="logo" href="#"><i aria-hidden="true"></i>Evenbooks</a>${nav.map(([k, n]) => html`<a class="nav" href="#/${k}" ${k === now ? new Raw('aria-current="page"') : ''}>${n}</a>`)}<div class="foot">${org.name}<br>${org.demo ? 'Demo, deleted after 7 days' : role === 'viewer' ? 'Read only' : ''}<br><button class="link" data-act="signin">Switch company</button></div>`);
  if (innerWidth < 821) $('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  try {
    const [h, after] = await PAGES[now](m[2] && decodeURIComponent(m[2]), m[3] && decodeURIComponent(m[3]));
    if (mine !== turn) return;
    put($('main'), h); document.title = `${$('main h1')?.textContent || 'Evenbooks'} · ${org.name}`; after?.();
    if (shown !== location.hash) { shown = location.hash; scrollTo(0, 0); }
  } catch (e) { if (mine === turn) put($('main'), html`${head('This page did not load')}<p>${e.message}</p><p><button data-act="retry">Try again</button></p>`); }
}
ACTS.retry = () => render();
document.addEventListener('click', (e) => { const b = e.target.closest('[data-act]'); if (b) { act(() => ACTS[b.dataset.act](b)); return; } const r = e.target.closest('tr[data-go]'); if (r && !e.target.closest('a,button')) location.hash = r.dataset.go; });
addEventListener('hashchange', () => { if (dlg.open) dlg.close(); render(); });

const pad = () => { const [a, b, c] = ['#p1', '#p2', '#p3'].map((i) => units($(i).value)), s = $('#stamp'), d = a + b - c, bad = Number.isNaN(d); $('#pd').textContent = bad ? '' : show(a + b); $('#pc').textContent = bad ? '' : show(c); s.className = bad || d ? 'no' : ''; s.textContent = bad ? 'Refused: that is not an amount.' : d ? `Refused: off by ${show(Math.abs(d))}. Nothing was written.` : 'Balanced. This one can be posted.'; };
$('#pad').oninput = pad; $('#pad').onsubmit = (e) => e.preventDefault(); pad();

const SAID = { google_indisponivel: 'Google sign-in is not available on this server', acesso_negado: 'You closed the Google screen, so nothing changed', sessao_expirada: 'The sign-in took too long. Try again', falha_login: 'Google did not confirm the sign-in. Try again', email_nao_verificado: 'Google has not verified this email address' };
async function boot() {
  const no = new URLSearchParams(location.search).get('erro'), after = sessionStorage.getItem('after'); sessionStorage.removeItem('after');
  if (no) history.replaceState(null, '', location.pathname + location.hash);
  await loadMe(); await render();
  if (no) toast(SAID[no] || SAID.falha_login, true);
  else if (after && me.person) await act(() => (after.startsWith('eb_') ? keep(after) : me.companies.length ? (location.hash = '#/home') : ACTS.signin()));
}
boot();
