# Проверка изоляции и раздельный выпуск

Только после репетиции с четырьмя реальными Compose-файлами. Для !override требуется Compose 2.24.4 или новее. Контейнеры приложения должны содержать пользователя node, а client-bot должен использовать правильную команду и оставаться в отключённом состоянии без polling. Проверьте фактический GID и отсутствие переопределения entrypoint, bridge, volume и CA. Секреты из env_file доступны администратору Docker. Не выдавать группе docker доступ пользователю приложения.

```bash
cd "$LIVE"
docker compose version
test "$(stat -c %u:%a "$R/runtime.url")" = 0:600
export SG_RUNTIME_URL
IFS= read -r SG_RUNTIME_URL <"$R/runtime.url"
H=("${N[@]}" -f "$R/src/ops/compose.yml")
"${H[@]}" config --quiet
"${H[@]}" config --format json 2>/dev/null | python3 "$R/src/scripts/check-compose.py"
"${H[@]}" config --format json 2>/dev/null | python3 "$R/src/scripts/ru-preflight.py" verify "$PREVIOUS" "$R/shield.env"
```

Ожидаются pgdata с точным именем slotguard_pgdata, отсутствие портов базы, backend только loopback, разные сети, нет привилегий, socket, host namespace, дополнительных ключей или записываемых bind. При любом REVIEW или нехватке RAM остановиться. Суммарные лимиты не резервируют память для ядра, Nginx и архивации. Подобрать по измерениям.

Замена сети PostgreSQL требует отдельного согласованного перезапуска, резервной копии и закрытия трафика. Для запуска миграций по инструкции Beget используйте N до перехода на H. После этого в отдельном окне с созданной runtime-ролью, проверенным URL и каталогом отчётов выполните на копии, затем только с согласия на VPS

```bash
"${N[@]}" stop backend client-bot
"${H[@]}" up -d --no-deps --no-build --pull never --wait postgres
"${H[@]}" up -d --no-deps --no-build --pull never --wait backend client-bot
"${H[@]}" ps --services --status running
"${H[@]}" exec -T backend node -e 'if(process.getuid()===0||require("fs").existsSync("/var/run/docker.sock"))process.exit(1)'
curl -fsS http://127.0.0.1:3000/health >/dev/null
```

Проверить существующие данные, права, TZ, read-only, tmpfs, ограничения памяти, CPU, PID, доступ к отчёту, цепочку MAX и журнал. Healthcheck client-bot подтверждает настройки отключения, не доступность Telegram. Не открывать трафик до проверки. После изменения сети повторить проверку firewall. При откате сети остановить H backend и client-bot, вернуть исходный postgres через `"${C[@]}" up -d --no-deps --no-build --pull never --wait postgres` с тем же томом и версией, затем выполнить возврат приложения из инструкции Beget. Удалять сети или тома не требуется. После операций `unset SG_RUNTIME_URL`. Для следующих запусков H заново импортировать защищённый файл.
