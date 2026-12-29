import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { world } from './common.mjs';
import { routes } from '../src/routes.js';
import { assinar, SESSAO } from '../src/session.js';
import { open } from '../sqlite.mjs';
import { serve } from '../server.mjs';

const O = 'https://evenbooks.test', G = { GOOGLE_CLIENT_ID: 'id.test', GOOGLE_CLIENT_SECRET: 'x' };
const google = (o = {}) => { const w = world(open()); Object.assign(w.env, G, o); return w; };
const person = async (w, name, x = {}) => { const s = await assinar({ sub: `g-${name}`, email: `${name}@example.com`, nome: name, exp: Date.now() + 1e6, ...x }, w.env.SALT);
  const h = { cookie: `${SESSAO}=${s}`, origin: O }, post = async (p, b, extra = {}) => { const r = await w.http(p, { method: 'POST', headers: { ...h, ...extra }, body: JSON.stringify(b) }); return { status: r.status, ...(await r.json()) }; };
  return { h, post, me: async () => (await w.http('/api/me', { headers: h })).json(), op: (co, n, a = {}, extra = {}) => post(`/api/v1/${n}`, a, { 'x-evenbooks-company': co, ...extra }) }; };

test('the whole sign-in: Google sends the person back, the session opens, a forged state does not', async () => {
  const w = google(), go = await w.http('/auth/google'), to = new URL(go.headers.get('location')), seal = go.headers.get('set-cookie').split(';')[0];
  assert.equal(to.host, 'accounts.google.com'); assert.equal(to.searchParams.get('redirect_uri'), `${O}/auth/google/retorno`); assert.equal(to.searchParams.get('code_challenge_method'), 'S256');
  const back = (state, verified = true) => routes(new Request(`${O}/auth/google/retorno?code=c&state=${state}`, { headers: { cookie: seal } }), w.env, { fetcher: async () => Response.json({ id_token: 't' }), verify: async (t, { nonce }) => { assert.equal(nonce, to.searchParams.get('nonce')); return { sub: 'g-ana', email: 'ana@example.com', nome: 'Ana', verificado: verified }; } });
  const ok = await back(to.searchParams.get('state')); assert.equal(ok.headers.get('location'), `${O}/`);
  const cookie = ok.headers.getSetCookie().find((c) => c.startsWith(SESSAO)); assert.match(cookie, /HttpOnly; Secure; SameSite=Lax/);
  assert.deepEqual(await (await w.http('/api/me', { headers: { cookie: cookie.split(';')[0] } })).json(), { google: true, person: { name: 'Ana', email: 'ana@example.com' }, companies: [] });
  assert.match((await back('other')).headers.get('location'), /erro=sessao_expirada/); assert.match((await back(to.searchParams.get('state'), false)).headers.get('location'), /erro=email_nao_verificado/);
  assert.equal((await w.http('/api/me', { headers: { cookie: `${cookie.split(';')[0].slice(0, -3)}abc` } }).then((r) => r.json())).person, undefined);
});
test('signed in, a person opens companies without any key and nobody else sees them', async () => {
  const w = google(), ana = await person(w, 'ana'), bob = await person(w, 'bob'), made = await ana.op('new', 'company_create', { name: 'Acme' });
  assert.equal(made.status, 201); assert.equal(made.key, undefined); const co = made.company.id;
  await ana.op('new', 'company_create', { name: 'Birch' }); assert.deepEqual((await ana.me()).companies.map((c) => [c.name, c.role]), [['Acme', 'owner'], ['Birch', 'owner']]);
  const e = await ana.op(co, 'journal_post', { date: '2026-12-01', lines: [{ account: '1000', debit: '5' }, { account: '3000', credit: '5' }] }); assert.equal(e.status, 200);
  assert.equal((await ana.op(co, 'journal_list')).entries[0].posted_by, 'ana');
  assert.equal((await bob.op(co, 'overview')).status, 401); assert.deepEqual((await bob.me()).companies, []);
  assert.equal((await w.http('/api/v1/overview', { headers: { 'x-evenbooks-company': co } })).status, 401);
});
test('another site cannot use the session: wrong origin, no header, no CORS for it', async () => {
  const w = google(), ana = await person(w, 'ana'), co = (await ana.op('new', 'company_create', { name: 'Acme' })).company.id;
  assert.equal((await ana.op(co, 'company_delete', { confirm: 'Acme' }, { origin: 'https://evil.test' })).status, 401);
  assert.equal((await ana.post('/api/v1/company_delete', { confirm: 'Acme' })).status, 401);
  assert.equal((await ana.post('/auth/out', {}, { origin: 'https://evil.test' })).status, 403); assert.equal((await ana.post('/api/me/link', { key: 'x' }, { origin: 'https://evil.test' })).status, 403);
  const pre = await w.http('/api/v1/overview', { method: 'OPTIONS' }); assert.doesNotMatch(pre.headers.get('access-control-allow-headers'), /x-evenbooks/); assert.equal(pre.headers.get('access-control-allow-credentials'), null);
  assert.equal((await w.http('/api/me', { headers: ana.h })).headers.get('access-control-allow-origin'), null);
  assert.equal((await w.http('/auth/out', { method: 'POST', headers: ana.h })).headers.get('set-cookie').includes('Max-Age=0'), true);
});
test('an invited email gets in with its role, stays bound to that Google account, and loses access when removed', async () => {
  const w = google(), ana = await person(w, 'ana'), co = (await ana.op('new', 'company_create', { name: 'Acme' })).company.id;
  assert.equal((await ana.op(co, 'person_add', { email: ' Bob@Example.com ', role: 'viewer' })).signed_in, false);
  const bob = await person(w, 'bob'); assert.equal((await bob.op(co, 'overview')).status, 401); assert.equal((await bob.me()).companies[0].role, 'viewer');
  assert.equal((await bob.op(co, 'overview')).status, 200); assert.equal((await bob.op(co, 'account_create', { code: '6999', name: 'X', type: 'expense' })).status, 403); assert.equal((await bob.op(co, 'person_add', { email: 'eve@example.com', role: 'owner' })).status, 403);
  const heir = await person(w, 'bob', { sub: 'g-someone-else' }); assert.deepEqual((await heir.me()).companies, []);
  const l = (await ana.op(co, 'person_list')).people, me = l.find((p) => p.you); assert.equal(l.length, 2);
  assert.equal((await ana.op(co, 'person_remove', { id: me.id })).status, 409); assert.equal((await ana.op(co, 'person_add', { email: me.email, role: 'viewer' })).status, 409); assert.equal((await ana.op(co, 'person_add', { email: 'nope', role: 'viewer' })).status, 400);
  assert.equal((await ana.op(co, 'person_remove', { id: l.find((p) => !p.you).id })).status, 200); assert.equal((await bob.op(co, 'overview')).status, 401);
});
test('books that only a key opened can move into the account, with the owner key and only with it', async () => {
  const w = google(), key = await w.company(), ana = await person(w, 'ana'), low = (await w.op(key, 'key_create', { name: 'Accountant', role: 'viewer' })).key;
  assert.equal((await ana.post('/api/me/link', { key: low })).status, 403); assert.equal((await ana.post('/api/me/link', { key: `eb_${'0'.repeat(48)}` })).status, 404);
  assert.equal((await ana.post('/api/me/link', { key })).status, 200); assert.equal((await ana.post('/api/me/link', { key })).status, 200);
  const { companies } = await ana.me(); assert.deepEqual(companies.map((c) => [c.name, c.role]), [['Acme', 'owner']]); assert.equal((await w.op(key, 'overview')).status, 200);
  await ana.op(companies[0].id, 'company_delete', { confirm: 'Acme' }); assert.equal(w.raw.prepare('SELECT COUNT(*) n FROM people').get().n, 0);
});
test('without a Google client the server says so and keys keep working', async () => {
  const w = world(); assert.deepEqual(await (await w.http('/api/me')).json(), { google: false }); assert.equal((await w.http('/auth/google')).status, 404);
  assert.equal((await w.op(await w.company(), 'overview')).status, 200);
});
test('self-hosted: both cookies of the sign-in reach the browser', async () => {
  const env = { DB: open(), SALT: 's'.repeat(32), ORIGIN: 'https://books.test', ...G }, deps = { fetcher: async () => Response.json({ id_token: 't' }), verify: async () => ({ sub: 'g', email: 'ana@example.com', nome: 'Ana', verificado: true }) }, s = serve(env, console.error, deps).listen(0, '127.0.0.1'); await once(s, 'listening');
  try { const u = `http://127.0.0.1:${s.address().port}`, r = await fetch(`${u}/auth/google`, { redirect: 'manual' }); assert.match(r.headers.get('location'), /books\.test%2Fauth%2Fgoogle%2Fretorno/); 
    const back = await fetch(`${u}/auth/google/retorno?code=c&state=${new URL(r.headers.get('location')).searchParams.get('state')}`, { redirect: 'manual', headers: { cookie: r.headers.getSetCookie()[0].split(';')[0] } });
    assert.equal(back.headers.getSetCookie().length, 2); assert.equal((await (await fetch(`${u}/api/me`, { headers: { cookie: back.headers.getSetCookie()[0].split(';')[0] } })).json()).person.name, 'Ana');
  } finally { s.close(); s.closeAllConnections(); }
});
