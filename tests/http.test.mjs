import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { world } from './common.mjs';
import { OPERATIONS } from '../src/operations.js';
import { open } from '../sqlite.mjs';
import { serve } from '../server.mjs';

const rpc = async (w, path, method, params, h = {}) => (await w.http(path, { method: 'POST', headers: h, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
test('MCP: without a key only company_create shows; with the key an agent keeps the books', async () => {
  const w = world(); assert.equal((await rpc(w, '/mcp', 'initialize', { protocolVersion: '2025-06-18' })).result.serverInfo.name, 'evenbooks');
  assert.deepEqual((await rpc(w, '/mcp', 'tools/list')).result.tools.map((t) => t.name), ['company_create']);
  const { key } = (await rpc(w, '/mcp', 'tools/call', { name: 'company_create', arguments: { name: 'Acme' } })).result.structuredContent;
  assert.equal((await rpc(w, `/mcp/${key}`, 'tools/list')).result.tools.length, Object.keys(OPERATIONS).length);
  const e = (await rpc(w, `/mcp/${key}`, 'tools/call', { name: 'opening_balances', arguments: { date: '2026-01-01', lines: [{ account: 'Checking', debit: '50' }] } })).result; assert.equal(e.isError, false); assert.equal(e.structuredContent.lines[1].account, '3000');
  assert.equal((await rpc(w, '/mcp', 'tools/call', { name: 'overview', arguments: {} })).result.isError, true); assert.equal((await rpc(w, '/mcp', 'tools/call', { name: 'constructor' })).error.code, -32602);
  assert.equal((await w.http('/mcp', { method: 'POST', body: '{"jsonrpc":"2.0","method":"notifications/initialized"}' })).status, 202);
});
test('REST: reads by GET, writes only by POST, clear errors, no stack traces', async () => {
  const w = world(), key = await w.company(), h = { authorization: `Bearer ${key}` };
  assert.equal((await w.http('/api/v1/overview', { headers: h })).status, 200); assert.equal((await w.http('/api/v1/journal_list?limit=5', { headers: h })).status, 200); assert.equal((await w.http('/api/v1/company_delete', { headers: h })).status, 405);
  assert.equal((await w.http('/api/v1/overview')).status, 401); assert.equal((await w.http('/api/v1/journal_post', { method: 'POST', headers: h, body: '{' })).status, 400); assert.equal((await w.http('/api/v1/toString', { method: 'POST' })).status, 404);
  const r = await (await w.http('/api/v1/journal_post', { method: 'POST', headers: h, body: '{"dat":1}' })).json(); assert.match(r.message, /unknown argument "dat"/);
  assert.equal(Object.keys((await (await w.http('/openapi.json')).json()).paths).length, Object.keys(OPERATIONS).length);
});
test('one network cannot open companies without limit', async () => {
  const w = world(), go = () => w.http('/api/v1/company_create', { method: 'POST', headers: { 'cf-connecting-ip': '1.2.3.4' }, body: '{"name":"x"}' }); let last;
  for (let i = 0; i < 21; i++) last = await go(); assert.equal(last.status, 429);
});
const live = async (env, f) => { const s = serve(env).listen(0, '127.0.0.1'); await once(s, 'listening'); try { await f(`http://127.0.0.1:${s.address().port}`); } finally { s.close(); s.closeAllConnections(); } };
test('self-hosted: a real server on a real port, and SIGNUP=off closes the door', async () => {
  const make = (u) => fetch(`${u}/api/v1/company_create`, { method: 'POST', body: '{"name":"Mine"}' });
  await live({ DB: open() }, async (u) => { assert.equal((await make(u)).status, 201); assert.match(await (await fetch(u)).text(), /Evenbooks/); });
  await live({ DB: open(), SIGNUP: 'off' }, async (u) => assert.equal((await make(u)).status, 403));
});
