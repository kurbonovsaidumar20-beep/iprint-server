# iPrint.tj — приложение + сервер

```
index.html        приложение (в облачном режиме само находит сервер по /api/health)
server/           Node 22, SQLite, pdfkit — без внешних сервисов
  server.js       API: вход по SMS-коду, профиль/дизайны, заказы, услуга дизайна, оплата, админ
  pricing.js      ЕДИНАЯ таблица цен — итог считает сервер, а не браузер
  pdf.js          печатный PDF: вылеты 3 мм + метки реза (?proof=1 — розовый контур реза)
  notify.js       SMS (заглушка-консоль) и Telegram
  admin.html      админка типографии: /admin (заказы, статусы, PDF, эскизы дизайнеров)
  test.sh         33 автопроверки
```

## Запуск локально
    cd server && npm install
    DEMO_MODE=1 ADMIN_TOKEN=secret WEBHOOK_SECRET=secret2 npm start     # http://localhost:8080 ; админка /admin
    ./test.sh

## В облако (Docker, из корня iprint-app)
    docker build -f server/Dockerfile -t iprint .
    docker run -p 8080:8080 -v iprint-data:/data -e ADMIN_TOKEN=... -e WEBHOOK_SECRET=... -e DEMO_MODE=0 iprint
Подойдёт любой хостинг с Docker и постоянным диском (Fly.io, Railway, VPS). БД — файл /data/iprint.db: делайте бэкап.

## Что подключить перед боем (DEMO_MODE=0)
1. **SMS-шлюз** — реализовать `sms()` в notify.js (сейчас пишет в лог). Без этого в бою никто не войдёт.
2. **Оплата** — в server.js `payFor()` создаёт ссылку на демо-страницу. Заменить на создание платежа у вашего провайдера; провайдер вызывает `POST /api/payments/webhook` с заголовком `x-signature` = HMAC-SHA256(тело, WEBHOOK_SECRET).
3. **HTTPS** и ограничение `CORS_ORIGIN` вашим доменом.
4. **Эмодзи в PDF не печатаются** (нет шрифта) — заменить векторными иконками или картинками.
5. Прочие шрифты макета (Playfair, Oswald, Pacifico) в PDF заменяются на DejaVu — положите нужные .ttf в server/fonts и сопоставьте в pdf.js.
6. Загруженные клиентом изображения: PNG/JPEG попадают в PDF, остальные форматы пропускаются.

## План развёртывания (рекомендация: Railway, Hobby $5/мес)
1. Создать приватный репозиторий GitHub с этой папкой (railway.json уже указывает на server/Dockerfile).
2. Railway → New Project → Deploy from GitHub repo → выбрать репозиторий.
3. Добавить Volume, смонтировать в `/data` (там живёт база iprint.db).
4. Variables: `DEMO_MODE=1` на первые дни (тест), затем `0`; `ADMIN_TOKEN` и `WEBHOOK_SECRET` — случайные строки от 16 символов
   (без них в режиме DEMO_MODE=0 сервер не запустится); `CORS_ORIGIN=https://ваш-домен`.
5. Settings → Networking → Generate Domain (HTTPS выдаётся автоматически), позже — свой домен iprint.tj.
6. Проверить: `/api/health` → `{"ok":true}`, вход, заказ, `/admin`.
Альтернатива: любой VPS с Docker (команды выше) + Caddy/nginx для HTTPS.
