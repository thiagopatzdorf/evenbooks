//   GET  /  /s/<file>  /llms.txt  /openapi.json  /api/health
//   POST /api/v1/<operation>   (GET for the ones that only read)     POST /mcp  /mcp/<key>
//   GET  /auth/google  /auth/google/retorno  /api/me     POST /api/me/link  /auth/out     (only with a Google client configured)
import { OPERATIONS, call } from './operations.js';
import { answer } from './mcp.js';
import { loginGoogle } from './login.js';
import { verificarIdToken } from './idtoken.js';
import { link, mine } from './people.js';
import { wipe } from './company.js';
import { sha256 } from './money.js';
import { FILES, HTML } from './site.js';

const SAFE = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'strict-transport-security': 'max-age=31536000' };
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'authorization, content-type, mcp-protocol-version', 'access-control-max-age': '86400' };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const json = (o, status = 200, h = {}) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...SAFE, ...CORS, ...h } });
export const MAX_BODY = 4 * 1024 * 1024;

export function openapi(origin) {
  return { openapi: '3.1.0', info: { title: 'Evenbooks', version: '1', description: 'Open-source double-entry accounting. Money is text in the company currency.', license: { name: 'MIT' } }, servers: [{ url: origin }], security: [{ key: [] }], components: { securitySchemes: { key: { type: 'http', scheme: 'bearer' } } },
    paths: Object.fromEntries(Object.entries(OPERATIONS).map(([n, o]) => [`/api/v1/${n}`, { post: { operationId: n, summary: o.does, ...(o.public ? { security: [] } : {}), requestBody: { content: { 'application/json': { schema: o.input } } }, responses: { [o.public ? 201 : 200]: { description: 'JSON' }, default: { description: '{error, message}' } } } }])) };
}
async function body(req) {
  if (Number(req.headers.get('content-length') || 0) > MAX_BODY) return { big: true };
  const t = await req.text();
  if (t.length > MAX_BODY) return { big: true };
  if (!t.trim()) return { v: {} };
  try { return { v: JSON.parse(t) }; } catch { return { bad: true }; }
}
/** Sign in with Google exists when the server has a Google client and a long SALT; without them the keys keep working. */
export const hasGoogle = (env) => Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && String(env.SALT || '').length >= 32);
const plain = (o, status = 200, h = {}) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...SAFE, ...h } });
async function session(req, env, deps, url, now) {
  if (!hasGoogle(env)) return { on: false };
  const g = loginGoogle(env.ORIGIN || url.origin), e = { ...env, SAL: env.SALT }, s = await g.quem(req, e);
  // The page sends this header with the cookie; another site cannot send it, nor pass the origin check on a POST.
  return { on: true, g, e, person: s && { sub: s.sub, email: s.email, name: s.nome || s.email, now }, ours: g.mesmaOrigem(req), verify: { verificar: deps.verify || verificarIdToken, ...(deps.fetcher ? { fetcher: deps.fetcher } : {}) } };
}
async function account(req, env, p, get, s) {
  if (p === '/api/me' && get) return plain({ google: s.on, ...(s.person ? { person: { name: s.person.name, email: s.person.email }, companies: await mine(env.DB, s.person) } : {}) });
  if (!s.on) return plain({ error: 'google', message: 'this server has no Google sign-in; use a key' }, 404);
  if (p === '/auth/google' && get) return s.g.iniciar(s.e);
  if (p === '/auth/google/retorno' && get) return s.g.retornar(req, s.e, s.verify);
  if (req.method !== 'POST') return plain({ error: 'method', message: 'use POST' }, 405);
  if (!s.ours) return plain({ error: 'origin', message: 'this only works from the page itself' }, 403);
  if (p === '/auth/out') return plain({ ok: true }, 200, { 'set-cookie': s.g.sair() });
  if (!s.person) return plain({ error: 'session', message: 'sign in with Google first' }, 401);
  const b = await body(req), r = await link(env, String(b.v?.key || ''), s.person);
  return plain(r.body, r.status);
}
const ACCOUNT = new Set(['/api/me', '/api/me/link', '/auth/google', '/auth/google/retorno', '/auth/out']);
export async function routes(req, env, deps = {}) {
  const url = new URL(req.url), p = url.pathname, m = req.method, now = deps.now ? deps.now() : Date.now(), get = m === 'GET' || m === 'HEAD';
  if (m === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (get && p === '/') return new Response(HTML, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300', 'content-security-policy': CSP, ...SAFE } });
  if (get && Object.hasOwn(FILES, p)) return new Response(FILES[p].body, { headers: { 'content-type': FILES[p].type, 'cache-control': p.startsWith('/s/') ? 'public, max-age=31536000, immutable' : 'public, max-age=300', ...SAFE } });
  if (get && p === '/openapi.json') return json(openapi(url.origin));
  if (get && p === '/api/health') return json({ ok: Boolean((await env.DB.prepare('SELECT 1 x').first())?.x), signup: env.SIGNUP !== 'off' });
  if (ACCOUNT.has(p)) return account(req, env, p, get, await session(req, env, deps, url, now));
  const ip = req.headers.get('cf-connecting-ip'), d = { now, who: ip && env.SALT ? (await sha256(`${env.SALT}|${ip}`)).slice(0, 24) : null };
  const bearer = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '') || null, run = (n, key, a) => call(env, n, key, a, d);
  const mm = p.match(/^\/mcp(?:\/(eb_[0-9a-f]{48}))?$/);
  if (mm) {
    if (m !== 'POST') return json({ error: 'method', message: 'MCP over HTTP: use POST' }, 405, { allow: 'POST' });
    const b = await body(req);
    if (b.big || b.bad || Array.isArray(b.v)) return json({ jsonrpc: '2.0', id: null, error: { code: b.bad ? -32700 : -32600, message: b.big ? 'body over 4 MB' : b.bad ? 'invalid JSON' : 'one request at a time' } }, b.big ? 413 : 400);
    const r = await answer(b.v, mm[1] || bearer, run);
    return r ? json(r) : new Response(null, { status: 202, headers: CORS });
  }
  const o = p.match(/^\/api\/v1\/([a-z_]{3,40})$/);
  if (o && Object.hasOwn(OPERATIONS, o[1])) {
    const op = OPERATIONS[o[1]];
    if (m !== 'POST' && !(get && op.read)) return json({ error: 'method', message: 'use POST' }, 405, { allow: 'POST' });
    const b = get ? { v: Object.fromEntries(url.searchParams) } : await body(req);
    if (b.big) return json({ error: 'size', message: 'body over 4 MB' }, 413);
    if (b.bad || !b.v || typeof b.v !== 'object' || Array.isArray(b.v)) return json({ error: 'json', message: 'send a JSON object' }, 400);
    // The session cookie counts only when the page asks for it by header (never for a bare link or an agent), and no key came along.
    const co = req.headers.get('x-evenbooks-company');
    if (co && !bearer) {
      const s = await session(req, env, deps, url, now);
      if (!s.person || (m === 'POST' && !s.ours)) return json({ error: 'session', message: 'your session ended; sign in again' }, 401);
      const r = await call(env, o[1], co === 'new' ? null : co, b.v, { ...d, person: s.person });
      return json(r.body, r.status);
    }
    const r = await run(o[1], bearer, b.v);
    return json(r.body, r.status);
  }
  return json({ error: 'not_found', message: 'see /openapi.json' }, 404);
}
/** Daily: old demo companies and rate counters. */
export async function daily(env, now = Date.now()) {
  const old = (await env.DB.prepare('SELECT id FROM orgs WHERE demo = 1 AND created < ? LIMIT 50').bind(now - 7 * 86400000).all()).results;
  for (const o of old) await wipe(env.DB, o.id);
  await env.DB.prepare('DELETE FROM usage WHERE day < ?').bind(Math.floor(now / 86400000) - 2).run();
  return { demos_deleted: old.length };
}
