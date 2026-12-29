// Companies and who gets in. A key belongs to one company and has one role; only its hash is stored. A person signs in with
// Google and may have many companies (people.js).
import { date, exponent, id, refuse, sha256, text } from './money.js';
import { CHART } from './ledger.js';
import { demoBooks } from './demo.js';
import { authPerson, stPerson } from './people.js';

const PER_DAY = 20;
const newKey = () => `eb_${[...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
export async function auth(env, key, now, person) {
  if (person && /^co_/.test(key || '')) return authPerson(env, person, key, now);
  if (!/^eb_[0-9a-f]{48}$/.test(key || '')) return null;
  const k = await env.DB.prepare('SELECT k.id kid, k.role, k.name kname, o.* FROM keys k JOIN orgs o ON o.id = k.org WHERE k.hash = ? AND o.closing = 0').bind(await sha256(key)).first();
  if (!k) return null;
  const { kid, role, kname, ...org } = k;
  return { db: env.DB, org, key: { id: kid, role, name: kname }, now, req: {} };
}
const stKey = async (db, org, role, name, now) => { const key = newKey(), kid = id('key'); return { key, kid, st: db.prepare('INSERT INTO keys (hash, id, org, role, name, created) VALUES (?, ?, ?, ?, ?, ?)').bind(await sha256(key), kid, org, role, name, now) }; };
export async function companyCreate(env, a, d) {
  if (env.SIGNUP === 'off') refuse('signup', 'this server does not accept new companies', 403);
  const demo = a.demo === true, name = text(demo ? a.name || 'Juniper Studio (demo)' : a.name, 'name', 120), currency = String(a.currency || 'USD').toUpperCase(), fy = Number(a.fiscal_year_start_month ?? 1);
  if (!/^[A-Z]{3}$/.test(currency)) refuse('currency', 'currency: a 3-letter code like USD');
  if (!Number.isInteger(fy) || fy < 1 || fy > 12) refuse('month', 'fiscal_year_start_month: 1 to 12');
  if (d.who) {
    const day = Math.floor(d.now / 86400000), u = await env.DB.prepare('INSERT INTO usage (day, who, n) VALUES (?, ?, 1) ON CONFLICT (day, who) DO UPDATE SET n = n + 1 RETURNING n').bind(day, d.who).first();
    if (Number(u.n) > PER_DAY) refuse('limit', `up to ${PER_DAY} new companies per day from the same network`, 429);
  }
  const org = { id: id('co'), name, currency, exp: exponent(currency), fy_month: fy, locked: '', next_invoice: 1001 }, p = d.person, k = p ? { st: stPerson(env.DB, org.id, p, 'owner', d.now) } : await stKey(env.DB, org.id, 'owner', 'Owner', d.now);
  await env.DB.batch([env.DB.prepare('INSERT INTO orgs (id, name, currency, exp, fy_month, demo, created) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(org.id, name, currency, org.exp, fy, Number(demo), d.now), k.st,
    env.DB.prepare("INSERT INTO accounts (org, code, name, type, detail) SELECT ?1, json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]') FROM json_each(?2)").bind(org.id, JSON.stringify(CHART))]);
  if (demo) await demoBooks({ db: env.DB, org, key: { name: p?.name || 'Owner', role: 'owner' }, now: d.now, req: {} });
  return { ...(p ? {} : { key: k.key }), company: show(org), ...(demo ? { note: 'Sample data. Demo companies are deleted after 7 days.' } : p ? {} : { note: 'Save this key: it is the only way into these books and it is not stored anywhere.' }) };
}
export const show = (o) => ({ id: o.id, name: o.name, currency: o.currency, fiscal_year_start_month: o.fy_month, locked_through: o.locked || null, ...(o.demo ? { demo: true } : {}) });
export const companyGet = async (c) => ({ company: show(c.org), key: { name: c.key.name, role: c.key.role } });
export async function companyUpdate(c, a) {
  const o = { ...c.org };
  if (a.name) o.name = text(a.name, 'name', 120);
  if (a.fiscal_year_start_month != null) { o.fy_month = Number(a.fiscal_year_start_month); if (!Number.isInteger(o.fy_month) || o.fy_month < 1 || o.fy_month > 12) refuse('month', 'fiscal_year_start_month: 1 to 12'); }
  if (a.locked_through !== undefined) o.locked = a.locked_through ? date(a.locked_through, 'locked_through') : '';
  await c.db.prepare('UPDATE orgs SET name = ?, fy_month = ?, locked = ? WHERE id = ?').bind(o.name, o.fy_month, o.locked, o.id).run();
  return { company: show(o) };
}
export async function wipe(db, org) {
  await db.batch([db.prepare('UPDATE orgs SET closing = 1 WHERE id = ?').bind(org),
    ...['reconciliations', 'payees', 'bank_lines', 'payments', 'doc_lines', 'docs', 'lines', 'entries', 'balances', 'taxes', 'contacts', 'accounts', 'keys', 'people'].map((t) => db.prepare(`DELETE FROM ${t} WHERE org = ?`).bind(org)), db.prepare('DELETE FROM orgs WHERE id = ?').bind(org)]);
}
export async function companyDelete(c, a) {
  if (a.confirm !== c.org.name) refuse('confirm', `to delete everything for good, send confirm with the exact company name: "${c.org.name}"`, 409);
  await wipe(c.db, c.org.id);
  return { deleted: true };
}
export async function keyCreate(c, a) {
  if (!['owner', 'writer', 'viewer'].includes(a.role)) refuse('role', 'role: owner, writer (posts entries) or viewer (only reads)');
  const name = text(a.name, 'name', 80), n = await c.db.prepare('SELECT COUNT(*) n FROM keys WHERE org = ?').bind(c.org.id).first();
  if (Number(n.n) >= 50) refuse('limit', 'up to 50 keys per company', 409);
  const k = await stKey(c.db, c.org.id, a.role, name, c.now);
  await k.st.run();
  return { key: k.key, id: k.kid, name, role: a.role, note: 'Shown only once.' };
}
export const keyList = async (c) => ({ keys: (await c.db.prepare('SELECT id, name, role, created FROM keys WHERE org = ? ORDER BY created').bind(c.org.id).all()).results.map((k) => ({ ...k, created: new Date(k.created).toISOString(), ...(k.id === c.key.id ? { this_one: true } : {}) })) });
export async function keyRevoke(c, a) {
  if (a.id === c.key.id) refuse('key', 'a key cannot revoke itself: use another owner key', 409);
  const r = await c.db.prepare('DELETE FROM keys WHERE org = ? AND id = ?').bind(c.org.id, text(a.id, 'id', 60)).run();
  return r.meta.changes ? { revoked: a.id } : refuse('key', 'no such key', 404);
}
