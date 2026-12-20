# Холдинг-MCP — мост между Claude и системами холдинга

Небольшой сервер, через который Claude (в claude.ai, на телефоне и в проекте «Холдинг») читает учёт систем холдинга,
по вашему подтверждению вносит изменения и каждое утро присылает сводку рисков в Telegram.
Сейчас подключена типография iPrint; торговля, общепит и карго добавляются сюда же отдельными модулями в `systems/`.

```
server.js          MCP-сервер (Streamable HTTP), журнал изменений, расписание сводки
systems/iprint.js  подключение к iPrint через его админский API (/api/admin/*)
risk.js            сводка и риски: выручка, зависшие, неоплаченные и незабранные заказы
test.js            автопроверки (npm test)
```

## Инструменты для Claude
| Инструмент | Что делает |
|---|---|
| `holding_overview` | какие системы подключены и отвечают ли они |
| `holding_risk_report` | сводка и риски за N дней по всем системам |
| `iprint_orders`, `iprint_design_requests` | заказы и заявки на дизайн iPrint с фильтрами |
| `iprint_set_order_status`, `iprint_set_request_status` | **изменение**: смена статуса; работает только при `ALLOW_WRITES=1`, каждое пишется в журнал |
| `holding_audit_log` | журнал изменений: кто, когда, что было, что стало |
| `holding_send_daily_report` | отправить сводку в ваш личный Telegram прямо сейчас |

Изменения Claude выполняет только после вашего подтверждения в разговоре (это прописано в инструкциях сервера и в описании каждого такого инструмента).

## Развёртывание на Railway (второй сервис рядом с iPrint)
1. В проекте Railway, где уже работает iPrint: **New → GitHub Repo →** этот же репозиторий.
2. В настройках нового сервиса: **Settings → Config-as-code → Railway config file** = `holding-mcp/railway.json`.
3. **Volume**: добавить и смонтировать в `/data` (там журнал изменений `holding.db`).
4. **Variables** (см. `.env.example`):
   - `MCP_SECRET` — случайная строка от 24 символов (например, сгенерировать менеджером паролей);
   - `IPRINT_URL` = адрес iPrint, `IPRINT_ADMIN_TOKEN` = его `ADMIN_TOKEN`;
     внутри Railway можно указать приватный адрес `http://<имя-сервиса-iprint>.railway.internal:8080`;
   - `ALLOW_WRITES=0` на первую неделю (только чтение), потом `1`;
   - `TG_BOT_TOKEN`, `TG_ADMIN_CHAT`, `DAILY_REPORT_HOUR=8` — для утренней сводки.
5. **Settings → Networking → Generate Domain**. Проверка: `https://<домен>/health` → `{"ok":true}`.

## Подключение к Claude
claude.ai → **Settings → Connectors → Add custom connector**:
- Name: `Холдинг`
- URL: `https://<домен>/mcp/<MCP_SECRET>`

Адрес с секретом — это ключ: не публикуйте его. Чтобы отозвать доступ Claude, смените `MCP_SECRET` в Railway;
админка iPrint и её `ADMIN_TOKEN` при этом не меняются (второй путь админ-доступа продолжает работать).

Как узнать свой `TG_ADMIN_CHAT`: написать боту любое сообщение и открыть
`https://api.telegram.org/bot<TG_BOT_TOKEN>/getUpdates` — число в `"chat":{"id":...}`.

## Локально
    npm install
    MCP_SECRET=$(openssl rand -hex 16) IPRINT_URL=http://localhost:8080 IPRINT_ADMIN_TOKEN=secret npm start   # порт 8080, задайте PORT при конфликте
    npm test
