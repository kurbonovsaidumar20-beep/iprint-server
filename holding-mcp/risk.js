// Сводка и риски по данным систем. Чистые функции: на вход заказы, на выход цифры.
const DAY = 864e5;

function iprintSummary(orders, requests, now = Date.now(), days = 7) {
  const from = now - days * DAY, prevFrom = from - days * DAY;
  // Оплачено: онлайн-оплата прошла, либо наличные при получении и заказ выдан.
  const paid = o => o.pay_status === 'paid' || (o.pay_status === 'cod' && o.st === 4);
  const awaitingPay = o => o.pay_status === 'pending' || o.pay_status === 'failed';
  const inRange = (o, a, b) => o.created >= a && o.created < b;
  const cur = orders.filter(o => inRange(o, from, now + 1)), prev = orders.filter(o => inRange(o, prevFrom, from));
  const sum = a => Math.round(a.filter(paid).reduce((s, o) => s + (o.total || 0), 0) * 100) / 100;
  const revenue = sum(cur), revenuePrev = sum(prev);
  const open = orders.filter(o => o.st < 4);
  const stuck = open.filter(o => now - o.created > 3 * DAY && o.st < 3);
  const readyNotPicked = open.filter(o => o.st === 3 && now - o.created > 5 * DAY);
  const unpaid = open.filter(o => awaitingPay(o) && now - o.created > DAY);
  const reqOpen = requests.filter(r => r.st < 4);
  const reqStale = reqOpen.filter(r => now - r.created > 2 * DAY && r.st < 2);
  const risks = [];
  if (revenuePrev > 0 && revenue < revenuePrev * 0.7) risks.push(`Выручка за ${days} дн. упала на ${Math.round((1 - revenue / revenuePrev) * 100)}% к прошлому периоду`);
  if (stuck.length) risks.push(`${stuck.length} заказ(ов) больше 3 дней не дошли до «готов к выдаче»: №${stuck.slice(0, 10).map(o => o.id).join(', №')}`);
  if (readyNotPicked.length) risks.push(`${readyNotPicked.length} готовых заказ(ов) не забрали больше 5 дней`);
  if (unpaid.length) risks.push(`${unpaid.length} открытых заказ(ов) ждут онлайн-оплату дольше суток`);
  if (reqStale.length) risks.push(`${reqStale.length} заявок на дизайн ждут эскиза больше 2 дней`);
  return {
    period_days: days,
    orders: cur.length, orders_prev: prev.length,
    revenue_paid: revenue, revenue_paid_prev: revenuePrev,
    open_orders: open.length, open_design_requests: reqOpen.length,
    stuck_order_ids: stuck.map(o => o.id), unpaid_order_ids: unpaid.map(o => o.id), ready_not_picked_ids: readyNotPicked.map(o => o.id),
    risks,
  };
}

function formatDaily(results, dateStr) {
  const lines = [`Сводка холдинга, ${dateStr}`];
  for (const r of results) {
    lines.push('', `▪ ${r.name}`);
    if (r.error) { lines.push(`  нет данных: ${r.error}`); continue; }
    const s = r.summary;
    lines.push(`  Заказы за ${s.period_days} дн.: ${s.orders} (было ${s.orders_prev})`);
    lines.push(`  Оплачено: ${s.revenue_paid} сом. (было ${s.revenue_paid_prev})`);
    lines.push(`  Открыто заказов: ${s.open_orders}, заявок на дизайн: ${s.open_design_requests}`);
    lines.push(...(s.risks.length ? s.risks.map(x => `  ⚠ ${x}`) : ['  Рисков не видно']));
  }
  return lines.join('\n');
}

module.exports = { iprintSummary, formatDaily, DAY };
