#!/bin/sh
# Запуск из папки server/: ./test.sh
cd "$(dirname "$0")" && rm -f /tmp/ip_test.db && DB_FILE=/tmp/ip_test.db PORT=8099 DEMO_MODE=1 ADMIN_TOKEN=adm WEBHOOK_SECRET=whs node --disable-warning=ExperimentalWarning server.js >/tmp/ip_srv.log 2>&1 &
PID=$!; sleep 1.5; node test.js; R=$?; kill $PID; exit $R
