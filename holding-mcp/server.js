// Холдинг-MCP: мост между Claude и системами холдинга (iPrint, далее торговля, общепит, карго).
// Claude подключается к нему как к своему коннектору (MCP, Streamable HTTP).
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { z } = require('zod');
const { makeIprint } = require('./systems/iprint');
const { iprintSummary, formatDaily, DAY } = require('./risk');

const TZ_OFFSET_H = 5; // Душанбе, UTC+5, без перехода на летнее время
const localDate = (t = Date.now()) => new Date(t + TZ_OFFSET_H * 36e5).toISOString().slice(0, 10);
const localHour = (t = Date.now()) => new Date(t + TZ_OFFSET_H * 36e5).getUTCHours();

function openDb(file) {
  const f = file || (fs.existsSync('/data') ? '/data/holding.db' : path.join(__dirname, 'holding.db'));
  const db = new DatabaseSync(f);
  db.exec(`CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY AUTOINCREMENT,t INTEGER,actor TEXT,system TEXT,action TEXT,target TEXT,before TEXT,after TEXT,reason TEXT,ok INTEGER,error TEXT);
           CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY,v TEXT);`);
  return db;
}

function makeApp({ env = process.env, iprint = makeIprint(), db = openDb(env.AUDIT_DB), fetchImpl = fetch } = {}) {
  const SECRET = env.MCP_SECRET || '';
  const WRITES = env.ALLOW_WRITES === '1';
  const systems = [iprint];

  const audit = (row) => db.prepare('INSERT INTO audit(t,actor,system,action,target,before,after,reason,ok,error) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(Date.now(), row.actor || 'claude', row.system, row.action, String(row.target ?? ''), JSON.stringify(row.before ?? null), JSON.stringify(row.after ?? null), row.reason || '', row.ok ? 1 : 0, row.error || null);

  const text = (obj) => ({ content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2) }] });
  const fail = (e) => ({ isError: true, content: [{ type: 'text', text: 'Ошибка: ' + (e && e.message || e) }] });
  const guard = (fn) => async (args) => { try { return await fn(args || {}); } catch (e) { return fail(e); } };

  async function collect(days) {
    const out = [];
    if (iprint.configured) {
      try { const [o, r] = await Promise.all([iprint.orders(), iprint.requests()]); out.push({ id: 'iprint', name: iprint.name, summary: iprintSummary(o, r, Date.now(), days) }); }
      catch (e) { out.push({ id: 'iprint', name: iprint.name, error: e.message }); }
    } else out.push({ id: 'iprint', name: iprint.name, error: 'не настроен' });
    return out;
  }

  async function sendTelegram(msg) {
    const tk = env.TG_BOT_TOKEN, chat = env.TG_ADMIN_CHAT;
    if (!tk || !chat) throw new Error('Не заданы TG_BOT_TOKEN и TG_ADMIN_CHAT');
    const r = await fetchImpl(`https://api.telegram.org/bot${tk}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text: msg }), signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error('Telegram ответил ' + r.status);
  }

  async function dailyReport() { return formatDaily(await collect(7), localDate()); }

  function buildMcp() {
    const s = new McpServer({ name: 'holding-mcp', version: '0.1.0' }, {
      instructions: 'Мост к системам учёта холдинга. Чтение можно выполнять свободно. Любое изменение (инструменты с пометкой «ИЗМЕНЕНИЕ») сначала покажите владельцу и выполняйте только после его явного подтверждения в разговоре; в reason укажите, кто и почему попросил.',
    });
    const RO = { readOnlyHint: true, openWorldHint: false };

    s.registerTool('holding_overview', { title: 'Системы холдинга', description: 'Список подключённых систем холдинга и их доступность.', annotations: RO },
      guard(async () => text({ writes_enabled: WRITES, systems: await Promise.all(systems.map(async x => ({ id: x.id, name: x.name, configured: x.configured, health: await x.health() }))) })));

    s.registerTool('holding_risk_report', { title: 'Сводка и риски', description: 'Сводка по всем системам за период: заказы, оплаченная выручка против прошлого периода, зависшие и неоплаченные заказы, риски.', inputSchema: { days: z.number().int().min(1).max(90).default(7).describe('Период в днях') }, annotations: RO },
      guard(async ({ days = 7 }) => text(await collect(days))));

    s.registerTool('iprint_orders', {
      title: 'iPrint: заказы', description: 'Заказы типографии iPrint (последние 300). Статусы: 0 принят, 1 проверка макета, 2 печать, 3 готов к выдаче, 4 выдан.',
      inputSchema: { status: z.number().int().min(0).max(4).optional(), open_only: z.boolean().default(false), unpaid_only: z.boolean().default(false), days: z.number().int().min(1).max(365).optional(), limit: z.number().int().min(1).max(300).default(50) },
      annotations: RO,
    }, guard(async ({ status, open_only, unpaid_only, days, limit = 50 }) => {
      let a = await iprint.orders();
      if (status != null) a = a.filter(o => o.st === status);
      if (open_only) a = a.filter(o => o.st < 4);
      if (unpaid_only) a = a.filter(o => o.pay_status !== 'paid');
      if (days) a = a.filter(o => o.created >= Date.now() - days * DAY);
      return text({ total: a.length, orders: a.slice(0, limit) });
    }));

    s.registerTool('iprint_design_requests', { title: 'iPrint: заявки на дизайн', description: 'Заявки на услугу дизайна (без картинок эскизов).', inputSchema: { open_only: z.boolean().default(true), limit: z.number().int().min(1).max(300).default(50) }, annotations: RO },
      guard(async ({ open_only = true, limit = 50 }) => { let a = await iprint.requests(); if (open_only) a = a.filter(r => r.st < 4); return text({ total: a.length, requests: a.slice(0, limit) }); }));

    const writeTool = (name, title, description, idKey, getList, apply) => s.registerTool(name, {
      title, description: 'ИЗМЕНЕНИЕ. ' + description + ' Выполнять только после явного подтверждения владельца.',
      inputSchema: { [idKey]: z.number().int().positive(), status: z.number().int().min(0).max(4), reason: z.string().min(3).describe('Кто попросил и зачем (для журнала)') },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    }, guard(async (a) => {
      if (!WRITES) throw new Error('Изменения выключены (ALLOW_WRITES≠1). Сделайте это в админке системы или включите ALLOW_WRITES.');
      const id = a[idKey], before = (await getList()).find(x => x.id === id);
      if (!before) throw new Error('Не найдено: №' + id);
      const was = { st: before.st };
      try { await apply(id, a.status); audit({ system: 'iprint', action: name, target: id, before: was, after: { st: a.status }, reason: a.reason, ok: true }); }
      catch (e) { audit({ system: 'iprint', action: name, target: id, before: was, after: { st: a.status }, reason: a.reason, ok: false, error: e.message }); throw e; }
      return text({ ok: true, id, from: was.st, to: a.status, note: 'Клиент получит уведомление от iPrint, если оно у него включено.' });
    }));
    writeTool('iprint_set_order_status', 'iPrint: сменить статус заказа', 'Меняет статус заказа типографии (0–4); клиенту уходит уведомление.', 'order_id', () => iprint.orders(), (id, st) => iprint.setOrderStatus(id, st));
    writeTool('iprint_set_request_status', 'iPrint: сменить статус заявки на дизайн', 'Меняет статус заявки на дизайн (0–4).', 'request_id', () => iprint.requests(), (id, st) => iprint.setRequestStatus(id, st));

    s.registerTool('holding_audit_log', { title: 'Журнал изменений', description: 'Последние изменения, сделанные через этот мост: кто, когда, что было и что стало.', inputSchema: { limit: z.number().int().min(1).max(500).default(50) }, annotations: RO },
      guard(async ({ limit = 50 }) => text(db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT ?').all(limit).map(r => ({ ...r, t: new Date(r.t).toISOString(), before: JSON.parse(r.before), after: JSON.parse(r.after) })))));

    s.registerTool('holding_send_daily_report', { title: 'Отправить сводку в Telegram', description: 'Отправляет сводку рисков владельцу в его личный админ-чат Telegram (TG_ADMIN_CHAT). Другим адресатам не отправляет.', annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true } },
      guard(async () => { const m = await dailyReport(); await sendTelegram(m); return text('Отправлено:\n\n' + m); }));
    return s;
  }

  function authorized(req, url) {
    if (SECRET.length < 24) return false;
    const eq = (a) => a.length === SECRET.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(SECRET));
    const m = url.pathname.match(/^\/mcp\/([^/]+)$/);
    if (m) return eq(decodeURIComponent(m[1]));
    const h = req.headers.authorization || '';
    return url.pathname === '/mcp' && h.startsWith('Bearer ') && eq(h.slice(7));
  }

  const handler = async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/health') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: true })); }
    if (!url.pathname.startsWith('/mcp')) { res.writeHead(404); return res.end(); }
    if (!authorized(req, url)) { res.writeHead(401, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: 'unauthorized' })); }
    if (req.method !== 'POST') { res.writeHead(405, { allow: 'POST' }); return res.end(); }
    // Без сессий: на каждый запрос свой сервер и транспорт.
    const server = buildMcp(), transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { transport.close(); server.close(); });
    try {
      let body = ''; for await (const c of req) { body += c; if (body.length > 1e6) throw new Error('too large'); }
      await server.connect(transport);
      await transport.handleRequest(req, res, body ? JSON.parse(body) : undefined);
    } catch (e) {
      if (!res.headersSent) { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32700, message: e.message }, id: null })); }
    }
  };

  // Ежедневная сводка в Telegram в DAILY_REPORT_HOUR по Душанбе (по умолчанию 8).
  function startScheduler() {
    if (!env.TG_BOT_TOKEN || !env.TG_ADMIN_CHAT) return null;
    const hour = +(env.DAILY_REPORT_HOUR ?? 8);
    return setInterval(async () => {
      const d = localDate();
      if (localHour() !== hour) return;
      const last = db.prepare("SELECT v FROM kv WHERE k='daily_sent'").get();
      if (last && last.v === d) return;
      db.prepare("INSERT INTO kv VALUES('daily_sent',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(d);
      try { await sendTelegram(await dailyReport()); } catch (e) { console.error('daily report', e.message); }
    }, 60e3);
  }

  return { handler, buildMcp, startScheduler, db };
}

if (require.main === module) {
  if ((process.env.MCP_SECRET || '').length < 24) { console.error('Задайте MCP_SECRET (не короче 24 символов)'); process.exit(1); }
  const app = makeApp();
  app.startScheduler();
  const port = +(process.env.PORT || 8080);
  http.createServer(app.handler).listen(port, () => console.log('holding-mcp на порту ' + port));
}

module.exports = { makeApp, openDb };
