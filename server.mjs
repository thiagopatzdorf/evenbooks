#!/usr/bin/env node
// Self-hosted Evenbooks: one process, one SQLite file, no dependencies. Node 22.13 or newer.
//   node server.mjs            http://127.0.0.1:4000, books in ./evenbooks.db
//   PORT, HOST, EVENBOOKS_DB   change where. SIGNUP=off refuses new companies once yours exists.
//   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, SALT (32+ random characters) and ORIGIN (https://books.example.com) turn on
//   Sign in with Google; the redirect to register at Google is ORIGIN/auth/google/retorno. Without them, keys are the way in.
// Put it behind HTTPS before opening it to a network: keys travel in the request.
import { createServer } from 'node:http';
import { open } from './sqlite.mjs';
import { MAX_BODY, daily, routes } from './src/routes.js';

export function serve(env, log = console.error, deps = {}) {
  return createServer(async (req, res) => {
    try {
      const parts = []; let n = 0;
      for await (const c of req) { n += c.length; if (n > MAX_BODY) { res.writeHead(413, { connection: 'close' }).end(); return; } parts.push(c); }
      const h = new Headers(); for (const [k, v] of Object.entries(req.headers)) if (k !== 'cf-connecting-ip') h.set(k, String(v));
      const r = await routes(new Request(new URL(req.url, `http://${req.headers.host || 'localhost'}`), { method: req.method, headers: h, body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(parts) }), env, deps);
      const out = Object.fromEntries(r.headers), cookies = r.headers.getSetCookie(); if (cookies.length) out['set-cookie'] = cookies; // two cookies are two headers
      res.writeHead(r.status, out).end(Buffer.from(await r.arrayBuffer()));
    } catch (e) { log(e); if (!res.headersSent) res.writeHead(500); res.end(); }
  });
}
if (import.meta.main ?? process.argv[1]?.endsWith('server.mjs')) {
  const file = process.env.EVENBOOKS_DB || 'evenbooks.db', port = Number(process.env.PORT || 4000), host = process.env.HOST || '127.0.0.1', env = { DB: open(file), ...Object.fromEntries(['SIGNUP', 'SALT', 'ORIGIN', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'].map((k) => [k, process.env[k]])) };
  serve(env).listen(port, host, () => console.log(`Evenbooks on http://${host}:${port}  (books in ${file})`));
  setInterval(() => daily(env).catch(console.error), 86400000).unref();
}
