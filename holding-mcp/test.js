const test = require('node:test'), assert = require('node:assert'), http = require('http');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { makeApp, openDb } = require('./server');
const { iprintSummary } = require('./risk');

const D = 864e5, now = Date.now();
const orders = [
  { id: 1001, st: 4, pay_status: 'paid', total: 100, created: now - 1 * D },
  { id: 1002, st: 1, pay_status: 'pending', total: 50, created: now - 4 * D },
  { id: 1003, st: 3, pay_status: 'paid', total: 70, created: now - 6 * D },
  { id: 1004, st: 4, pay_status: 'paid', total: 400, created: now - 10 * D },
];
const reqs = [{ id: 2001, st: 0, created: now - 3 * D }];
const SECRET = 'x'.repeat(32);

function fakeIprint() {
  const o = orders.map(x => ({ ...x }));
  return { id: 'iprint', name: 'iPrint', configured: true, health: async () => ({ ok: true }),
    orders: async () => o, requests: async () => reqs, calls: [],
    async setOrderStatus(id, st) { this.calls.push([id, st]); o.find(x => x.id === id).st = st; return { ok: true }; },
    async setRequestStatus() { return { ok: true }; } };
}

async function start(env) {
  const ip = fakeIprint(), app = makeApp({ env: { MCP_SECRET: SECRET, ...env }, iprint: ip, db: openDb(':memory:') });
  const srv = http.createServer(app.handler); await new Promise(r => srv.listen(0, r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const client = new Client({ name: 't', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp/${SECRET}`)));
  return { ip, srv, base, client, close: async () => { await client.close(); srv.closeAllConnections(); srv.close(); } };
}
const parse = r => JSON.parse(r.content[0].text);

test('сводка считает выручку и риски', () => {
  const s = iprintSummary(orders, reqs, now, 7);
  assert.equal(s.orders, 3); assert.equal(s.revenue_paid, 170); assert.equal(s.revenue_paid_prev, 400);
  assert.deepEqual(s.stuck_order_ids, [1002]); assert.deepEqual(s.ready_not_picked_ids, [1003]);
  assert.ok(s.risks.some(r => r.includes('упала')));
});

test('без секрета — 401', async () => {
  const t = await start({});
  try {
  assert.equal((await fetch(t.base + '/mcp/wrong', { method: 'POST' })).status, 401);
  assert.equal((await fetch(t.base + '/mcp', { method: 'POST' })).status, 401);
  assert.equal((await fetch(t.base + '/health')).status, 200);
  } finally { await t.close(); }
});

test('инструменты чтения работают', async () => {
  const t = await start({});
  try {
  const names = (await t.client.listTools()).tools.map(x => x.name);
  assert.ok(names.includes('iprint_orders') && names.includes('holding_risk_report'));
  const r = parse(await t.client.callTool({ name: 'iprint_orders', arguments: { open_only: true } }));
  assert.equal(r.total, 2);
  const risk = parse(await t.client.callTool({ name: 'holding_risk_report', arguments: { days: 7 } }));
  assert.equal(risk[0].summary.orders, 3);
  } finally { await t.close(); }
});

test('изменения выключены по умолчанию', async () => {
  const t = await start({});
  try {
  const r = await t.client.callTool({ name: 'iprint_set_order_status', arguments: { order_id: 1002, status: 2, reason: 'тест' } });
  assert.ok(r.isError); assert.equal(t.ip.calls.length, 0);
  } finally { await t.close(); }
});

test('изменение с ALLOW_WRITES пишется в журнал', async () => {
  const t = await start({ ALLOW_WRITES: '1' });
  try {
  const r = await t.client.callTool({ name: 'iprint_set_order_status', arguments: { order_id: 1002, status: 2, reason: 'владелец попросил' } });
  assert.ok(!r.isError, r.content[0].text); assert.deepEqual(t.ip.calls, [[1002, 2]]);
  const log = parse(await t.client.callTool({ name: 'holding_audit_log', arguments: {} }));
  assert.equal(log[0].target, '1002'); assert.deepEqual(log[0].before, { st: 1 }); assert.deepEqual(log[0].after, { st: 2 });
  } finally { await t.close(); }
});
