// People who sign in with Google. The session (login.js) says who the person is; this file says which books are theirs.
import { id, refuse } from './money.js';
import { auth, show } from './company.js';

const EMAIL = /^[^\s@<>"']{1,64}@[^\s@<>"']{1,190}\.[^\s@<>"'.]{2,}$/;
export const stPerson = (db, org, p, role, now) => db.prepare('INSERT INTO people (org, id, email, sub, name, role, created) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(org, id('pe'), p.email, p.sub, p.name, role, now);
export async function authPerson(env, person, org, now) {
  const k = await env.DB.prepare('SELECT p.id pid, p.role prole, o.* FROM people p JOIN orgs o ON o.id = p.org WHERE p.sub = ? AND p.org = ? AND o.closing = 0').bind(person.sub, org).first();
  if (!k) return null;
  const { pid, prole, ...o } = k;
  return { db: env.DB, org: o, key: { id: pid, role: prole, name: person.name }, now, req: {} };
}
/** The companies of a signed-in person. Pending invitations to this verified email become theirs here. */
export async function mine(db, p) {
  await db.prepare('UPDATE OR IGNORE people SET sub = ?, name = ? WHERE email = ? AND sub IS NULL').bind(p.sub, p.name, p.email).run();
  const r = await db.prepare('SELECT o.*, p.role FROM people p JOIN orgs o ON o.id = p.org WHERE p.sub = ? AND o.closing = 0 ORDER BY p.org LIMIT 200').bind(p.sub).all();
  return r.results.sort((a, b) => a.demo - b.demo || a.name.localeCompare(b.name)).map((o) => ({ ...show(o), role: o.role }));
}
/** Whoever holds an owner key may keep those books in their Google account. Lesser keys may not: revoking one has to end the access. */
export async function link(env, key, p) {
  const c = await auth(env, key, p.now);
  if (!c) return { status: 404, body: { error: 'key', message: 'this key opens nothing' } };
  if (c.key.role !== 'owner') return { status: 403, body: { error: 'role', message: 'only an owner key can do this; ask the owner to add your email' } };
  await c.db.prepare(`INSERT INTO people (org, id, email, sub, name, role, created) SELECT ?1, ?2, ?3, ?4, ?5, 'owner', ?6 WHERE NOT EXISTS (SELECT 1 FROM people WHERE sub = ?4 AND org = ?1)
    ON CONFLICT (org, email) DO UPDATE SET sub = excluded.sub, name = excluded.name, role = 'owner'`).bind(c.org.id, id('pe'), p.email, p.sub, p.name, p.now).run();
  await c.db.prepare("UPDATE people SET role = 'owner' WHERE sub = ? AND org = ?").bind(p.sub, c.org.id).run();
  return { status: 200, body: { company: show(c.org), role: 'owner' } };
}
export async function personAdd(c, a) {
  const email = String(a.email || '').trim().toLowerCase();
  if (!EMAIL.test(email)) refuse('email', 'email: the address of their Google account');
  if (!['owner', 'writer', 'viewer'].includes(a.role)) refuse('role', 'role: owner, writer (posts entries) or viewer (only reads)');
  const n = await c.db.prepare('SELECT COUNT(*) n, MAX(email = ?2 AND id = ?3) me FROM people WHERE org = ?1').bind(c.org.id, email, c.key.id).first();
  if (Number(n.me)) refuse('person', 'nobody changes their own role: ask another owner', 409);
  if (Number(n.n) >= 200) refuse('limit', 'up to 200 people per company', 409);
  await c.db.prepare('INSERT INTO people (org, id, email, role, created) VALUES (?, ?, ?, ?, ?) ON CONFLICT (org, email) DO UPDATE SET role = excluded.role').bind(c.org.id, id('pe'), email, a.role, c.now).run();
  return (await personList(c)).people.find((x) => x.email === email);
}
export const personList = async (c) => ({ people: (await c.db.prepare('SELECT id, email, name, role, sub, created FROM people WHERE org = ? ORDER BY created, id').bind(c.org.id).all()).results
  .map(({ sub, name, ...p }) => ({ ...p, ...(name ? { name } : {}), created: new Date(p.created).toISOString(), signed_in: Boolean(sub), ...(p.id === c.key.id ? { you: true } : {}) })) });
export async function personRemove(c, a) {
  if (a.id === c.key.id) refuse('person', 'nobody removes themselves: ask another owner', 409);
  const r = await c.db.prepare('DELETE FROM people WHERE org = ? AND id = ?').bind(c.org.id, String(a.id || '')).run();
  return r.meta.changes ? { removed: a.id } : refuse('person', 'no such person', 404);
}
