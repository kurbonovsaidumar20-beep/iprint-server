// Подключение к iPrint (типография) через его админский API.
// Нужны IPRINT_URL и IPRINT_ADMIN_TOKEN (тот же ADMIN_TOKEN, что в сервисе iPrint).
const ORDER_ST = ['принят', 'проверка макета', 'печать', 'готов к выдаче', 'выдан'];

function makeIprint({ url = process.env.IPRINT_URL, token = process.env.IPRINT_ADMIN_TOKEN, fetchImpl = fetch } = {}) {
  const base = String(url || '').replace(/\/+$/, '');
  const configured = Boolean(base && token);

  async function call(method, path, body) {
    if (!configured) throw new Error('iPrint не настроен: задайте IPRINT_URL и IPRINT_ADMIN_TOKEN');
    const r = await fetchImpl(base + path, {
      method,
      headers: { 'x-admin-token': token, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    if (!r.ok) throw new Error(`iPrint ответил ${r.status}: ${typeof data === 'string' ? data.slice(0, 200) : JSON.stringify(data)}`);
    return data;
  }

  const cleanOrder = o => ({ ...o, status: ORDER_ST[o.st] ?? String(o.st), created_iso: o.created ? new Date(o.created).toISOString() : null });
  // Эскизы и черновики — большие картинки base64; Claude они не нужны для учёта.
  const cleanReq = r => { const { sketch, draft, ...rest } = r; return { ...rest, has_sketch: Boolean(sketch), has_draft: Boolean(draft), created_iso: r.created ? new Date(r.created).toISOString() : null }; };

  return {
    id: 'iprint',
    name: 'iPrint — типография',
    configured,
    ORDER_ST,
    async health() {
      if (!configured) return { ok: false, error: 'не настроен' };
      try { const r = await fetchImpl(base + '/api/health', { signal: AbortSignal.timeout(8000) }); return { ok: r.ok, status: r.status }; }
      catch (e) { return { ok: false, error: e.message }; }
    },
    async orders() { return (await call('GET', '/api/admin/orders')).map(cleanOrder); },
    async requests() { return (await call('GET', '/api/admin/requests')).map(cleanReq); },
    async setOrderStatus(id, st) { return call('POST', `/api/admin/orders/${id}/status`, { st }); },
    async setRequestStatus(id, st) { return call('POST', `/api/admin/requests/${id}`, { st }); },
  };
}

module.exports = { makeIprint, ORDER_ST };
