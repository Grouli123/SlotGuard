# Обновление Beget без переустановки

План для владельца после проверки на изолированной копии в РФ. Команды Bash выполнять по блокам из одной защищённой сессии root без записи терминала. На рабочем сервере не выполнялись. При расхождении путей, прав или схемы остановиться. Скрипты прежних релизов имеют другие исходные SHA и не обновляют этот комплект. Не использовать git pull в каталоге восстановления.

## 1. Инвентаризация и проверка версии

Задать SHA проверенного коммита PR. Ветка сборки не доказывает версию контейнера. Сопоставить метки, тег и неизменяемый ID с актом прежнего развёртывания. Для сайта сверить контрольные суммы и отличия локальных файлов.

~~~bash
set -euo pipefail
set +x
umask 077
: "${SHA:?approved 40 character GitHub commit}"
[[ $SHA =~ ^[0-9a-f]{40}$ ]]
BASE=/opt/slotguard-updates
LIVE=/opt/SlotGuard-recovery
WEB=/var/www/lavie
cd "$LIVE"
df -h "$BASE" "$WEB" /var/backups/slotguard
docker system df
docker compose version
cid=$(docker ps -q --filter label=com.docker.compose.project=slotguard --filter label=com.docker.compose.service=backend)
[[ $cid =~ ^[a-f0-9]+$ ]]
OLD=$(docker inspect -f '{{.Config.Image}}' "$cid")
OLD=${OLD#slotguard-backend:}
[[ $OLD =~ ^[0-9a-f]{40}$ && $OLD != "$SHA" ]]
[[ $(docker image inspect -f '{{.Id}}' "slotguard-backend:$OLD") == "$(docker inspect -f '{{.Image}}' "$cid")" ]]
P=$BASE/final-$OLD
N=$BASE/final-$SHA
SRC=$BASE/source-$SHA
test -s "$P/compose-paths"
test -f "$P/env-paths"
test -f "$P/snapshot-paths"
test ! -e "$N" && test ! -e "$SRC" || exit 1
[[ $(paste -sd, "$P/compose-paths") == "$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$cid")" ]]
R=$BASE/release-d26fe523c7ce1d6c2fe5a60cc674b09635343b43/runtime.url
[[ ! -L $R && $(stat -c '%u:%a' "$R") =~ ^0:(400|600)$ ]]
dc() (
  local dir=$1 f
  shift
  local c=(docker compose -p slotguard)
  while IFS= read -r f; do test -f "$f"; c+=(--env-file "$f"); done < "$dir/env-paths"
  while IFS= read -r f; do test -f "$f"; c+=(-f "$f"); done < "$dir/compose-paths"
  SG_RUNTIME_URL=$(<"$R")
  [[ $SG_RUNTIME_URL =~ ^postgres(ql)?://sg_runtime[:@] ]] || exit 1
  export SG_RUNTIME_URL
  "${c[@]}" "$@"
)
dc "$P" config -q
dc "$P" config --services
git clone --branch feature/referrals-metrika https://github.com/Grouli123/SlotGuard.git "$SRC"
git -C "$SRC" checkout --detach "$SHA"
git -C "$SRC" merge-base --is-ancestor "$OLD" "$SHA"
git -C "$SRC" branch -r --contains "$SHA"
git -C "$SRC" diff --name-status "$OLD" "$SHA" -- backend/prisma/migrations site admin ops
~~~

Проверить все слои в сохранённом порядке, включая основной, telegram, schedule, timezone, new.yml, runtime.yml, patch.yml, max-admin.yml и все final.yml. При другом пути инвентаризации использовать подтверждённый каталог, не угадывать состав. Проверить чтение отчёта, сертификата, прежний volume PostgreSQL, сеть и права. Оставить DATA_POLICY=RU_STRICT, TELEGRAM_ENABLED=false, действующий список RU_APPROVED, SMTP, MAX, VK, SHIELD_INBOX_KEY и секреты без изменений. Оставить PRIVACY_REDACT=preview и METRIKA_ENABLED=false. Не добавлять metrika до отдельного допуска.

## 2. Сборка и подготовка

Собирать в чистом дереве на доверенной машине без production-секретов. Для админки Node 24, запуск npm под непривилегированным сборщиком. При внешней сборке перенести проверенный admin/dist в дерево релиза. Сайт статический. Убедиться, что в локальном сайте нет неперенесённых правок, симлинков, загрузок или приватных файлов. При несовпадении объединить только утверждённые публичные изменения на стенде. Сохранить config.js без замены ключей.

~~~bash
# В отдельной чистой сборочной копии того же SHA
(cd admin && npm ci --ignore-scripts && npm run build)
for f in site/*.js site/widget/*.js; do node --check "$f"; done
~~~

~~~bash
test -s "$SRC/admin/dist/index.html"
docker build -t "slotguard-backend:$SHA" "$SRC/backend"
mkdir -m 700 "$N"
cp "$P"/{compose-paths,env-paths,snapshot-paths} "$N/"
printf 'services:\n  backend:\n    image: slotguard-backend:%s\n' "$SHA" > "$N/final.yml"
printf '%s\n' "$N/final.yml" >> "$N/compose-paths"
for f in final.yml compose-paths env-paths; do printf '%s\n' "${N#/}/$f" >> "$N/snapshot-paths"; done
dc "$N" config -q
dc "$N" config --images | grep -Fx "slotguard-backend:$SHA"
for part in site admin; do
  test -d "$WEB/$part" && test ! -L "$WEB/$part" || exit 1
  test ! -e "$WEB/$part.old-$SHA"
  mkdir -m 755 "$WEB/$part.new-$SHA"
done
cp -a "$SRC/site/." "$WEB/site.new-$SHA/"
test -f "$WEB/site/config.js" && test ! -L "$WEB/site/config.js" || exit 1
cp -a "$WEB/site/config.js" "$WEB/site.new-$SHA/config.js"
python3 - "$WEB/site.new-$SHA/config.js" <<'PYCODE'
import pathlib, re, sys
p=pathlib.Path(sys.argv[1])
s=p.read_text()
v,n=re.subn(r'(?m)^([ \t]*var METRIKA_ID[ \t]*=[ \t]*)"[0-9]*";',r'\g<1>"115210334";',s)
if n!=1 or not re.search(r'metrikaId:\s*METRIKA_ID\b',s):
    raise SystemExit("STOP — проверить формат локального config.js")
p.write_text(v)
PYCODE
cp -a "$WEB/admin/." "$WEB/admin.new-$SHA/"
cp -a "$SRC/admin/dist/." "$WEB/admin.new-$SHA/"
chmod -R a+rX "$WEB/site.new-$SHA" "$WEB/admin.new-$SHA"
nginx -t
~~~

Ограничить доступ к новым и старым каталогам вне document root. Проверить права владельца и ACL. Для SmartCaptcha сохранить публичный ysc1_ в config.js и серверный ysc2_ только в SMARTCAPTCHA_SERVER_KEY, домен и разрешение captcha. Проверить /api/browser-policy. Проверить номер 115210334 в подготовленной копии. [Условия активации](REFERRALS_METRIKA.md) независимы от установки.

Сохранить прежний активный include сайта вне web root. Сравнить ops/nginx/site.conf с действующим блоком HTTPS и подготовить проверенную копию с локальными путями, сертификатами, прокси и лимитами. Только /measure.html и /captcha-frame.html должны разрешать вложение с того же сайта. Проверить наследование заголовков, отсутствие X-Frame-Options DENY на этих двух ответах, наличие запрета для основной страницы. Не добавлять провайдеров в script-src главной страницы. Обязательна проверка реальной SmartCaptcha на стенде. Если существующий файл не является отдельным include сайта, не применять команды замены файла до адаптации путей.

~~~bash
: "${SITE_INC:?absolute path to regular active include}" "${STAGED_INC:?reviewed new include}"
[[ $SITE_INC = /* && ! -L $SITE_INC && -f $SITE_INC && -s $STAGED_INC ]]
cp -p "$SITE_INC" "$N/nginx.before"
~~~

## 3. Окно обслуживания и миграция

Закрыть запись и изменения через существующий режим обслуживания, дождаться обработки очереди, остановить только backend. Убедиться, что webhook получит временную ошибку с повтором, не ложный успех. Снять [свежий снимок](BACKUP_AND_RESTORE.md). Не продолжать без проверенного восстановления. Задать DB_NETWORK по проверенной сети PostgreSQL и MIGRATION_ENV по локальному файлу root 0600 с единственным DATABASE_URL роли владельца объектов миграций. Не использовать sg_runtime для DDL. Не передавать URL в аргументах. Доверять только локальному Docker daemon.

~~~bash
: "${DB_NETWORK:?verified DB network}" "${MIGRATION_ENV:?protected owner env file}"
[[ ! -L $MIGRATION_ENV && $(stat -c '%u:%a' "$MIGRATION_ENV") = 0:600 ]]
dc "$P" stop backend
bash "$SRC/scripts/one-host-backup.sh" --snapshot "$P"
prisma_release() {
  docker run --rm --network "$DB_NETWORK" --env-file "$MIGRATION_ENV" \
    --entrypoint ./node_modules/.bin/prisma "slotguard-backend:$SHA" migrate "$@"
}
prisma_release status || echo "STOP — проверьте причину перед продолжением"
~~~

При ожидающей миграции status может вернуть 1. Остановиться и вручную проверить причину. После 17 базовых миграций допустимы только 20261218000100_privacy и 20261219000100_invites в этом порядке. Если первая уже применена, ожидается только вторая. В итоге 19 миграций. При ошибке соединения, незавершённых миграциях или расхождении остановиться. Миграция выдаёт точечные права существующим ролям. Не запускать повторную настройку ролей, seed, reset, db push или down.

~~~bash
prisma_release deploy
prisma_release status
dc "$N" exec -T postgres sh -ec 'psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
SELECT count(*) FROM "LegalVersion";
SELECT has_table_privilege('sg_runtime','"ReferralAccess"','UPDATE'),
       has_table_privilege('sg_backup','"ReferralAccess"','SELECT'); -- обе true
SELECT has_table_privilege('sg_runtime','"ConsentEvent"','INSERT'),
       has_table_privilege('sg_runtime','"ConsentEvent"','DELETE');
INSERT INTO "PrivacyConfig"(id,reminders) VALUES (1,false) ON CONFLICT DO NOTHING;
SELECT reminders FROM "PrivacyConfig" WHERE id=1;
SQL
~~~

Ожидаются 8 версий при исходных пяти без локальных редакций, true/false и при первичной установке false. Дополнительные утверждённые версии сверять отдельно. Последняя вставка блокирует новые напоминания при первом развёртывании до сверки старых согласий и адресатов. В чистой конфигурации по умолчанию они включены. Не перезаписывать существующее решение без владельца.

## 4. Переключение и проверка

~~~bash
dc "$N" up -d --no-deps --no-build --pull never backend
for i in {1..60}; do
  if curl -fsS --max-time 2 http://127.0.0.1:3000/health >/dev/null 2>&1; then break; fi
  sleep 2
done
curl -fsS http://127.0.0.1:3000/health
[[ $(docker inspect -f '{{.Image}}' "$(dc "$N" ps -q backend)") == "$(docker image inspect -f '{{.Id}}' "slotguard-backend:$SHA")" ]]
dc "$N" exec -T backend node - < "$SRC/scripts/check-runtime.cjs"
for part in site admin; do
  test ! -e "$WEB/$part.old-$SHA"
  mv "$WEB/$part" "$WEB/$part.old-$SHA"
  mv "$WEB/$part.new-$SHA" "$WEB/$part"
done
install -m 0644 "$STAGED_INC" "$SITE_INC"
if ! nginx -t || ! systemctl reload nginx; then
  cp -p "$N/nginx.before" "$SITE_INC"
  nginx -t && systemctl reload nginx
  exit 1 # оставить окно обслуживания, выполнить откат
fi
for f in measure captcha-frame; do
  curl -fsSI "https://lavie-massage.ru/$f.html" | grep -Ei '^(HTTP/|Content-Security-Policy:|X-Frame-Options:|Referrer-Policy:)'
done
for f in privacy consent cookies rules memo; do
  curl -fsS "https://lavie-massage.ru/$f.html" | cmp - "$SRC/site/$f.html"
done
curl -fsS https://lavie-massage.ru/api/browser-policy
curl -fsS https://admin.lavie-massage.ru/ >/dev/null
~~~

Проверять через разрешённый доступ в окне обслуживания. Обновить кеш статики. Проверить вход, TOTP, выход, календарь и слоты, просмотр без очистки, хеши, отчёт копирования и Shield. На тестовых аккаунтах пройти VK/MAX, код, свой статус и отказ. MAX Admin и SMTP только владельцу. Если активировать напоминания, проверить отсутствие старых неприменимых назначений и повторов. В ежедневную резервную копию добавить относительные пути только после проверки root-файла extra-paths.

~~~bash
extra=/etc/slotguard/extra-paths
[[ -f $extra && ! -L $extra && $(stat -c %u "$extra") = 0 ]]
cp -p "$extra" "$N/extra.before"
for f in final.yml compose-paths env-paths snapshot-paths; do
  line="${N#/}/$f"
  grep -Fxq "$line" "$extra" || printf '\n%s\n' "$line" >> "$extra"
done
bash "$SRC/scripts/one-host-backup.sh" --snapshot "$N"
~~~

При переходе с 072110b Telegram не менялся, пропустить этот блок. Telegram обновлять лишь при подтверждённом отдельном проекте slotguard-info и сохранённой изоляции. Записать прежний INFO_RELEASE и Compose-путь. Не запускать второй экземпляр. Не передавать SG_RUNTIME_URL.

~~~bash
export INFO_RELEASE="$SHA"
T=(docker compose --env-file /etc/slotguard/telegram-info.env -p slotguard-info -f "$SRC/ops/telegram-info.yml")
"${T[@]}" config -q
"${T[@]}" build telegram-info
"${T[@]}" up -d --no-deps --no-build telegram-info
unset INFO_RELEASE
~~~

Проверить изоляцию по [инструкции](../TELEGRAM-COMPLIANCE.md), /start, цены и ссылку на сайт. После успешной приёмки открыть запись, зафиксировать ID, SHA и состояние очереди. Удерживать старые образы и статику до завершения проверки.

## Откат приложения

Закрыть приём и остановить отправки. Восстановить переменные из записанного SHA и прежнего P, не вычислять OLD по уже обновлённому процессу. При сбое до миграции запустить прежний backend. При частичной миграции сначала проверить состояние БД. После миграции оставить добавочные таблицы и события. Только при подтверждённой обратной совместимости вернуть прежний комплект.

~~~bash
cp -p "$N/nginx.before" "$SITE_INC"
nginx -t
systemctl reload nginx
dc "$P" config -q
dc "$P" up -d --no-deps --no-build --pull never backend
for part in admin site; do
  if test -d "$WEB/$part.old-$SHA"; then
    test ! -e "$WEB/$part.failed-$SHA"
    if test -e "$WEB/$part"; then mv "$WEB/$part" "$WEB/$part.failed-$SHA"; fi
    mv "$WEB/$part.old-$SHA" "$WEB/$part"
  fi
done
curl --retry 30 --retry-connrefused --retry-delay 2 -fsS http://127.0.0.1:3000/health
~~~

Остановить новый telegram-info при проблеме, возвращать только проверенный информационный образ. Оставить новые пути в резервировании до разбора. Сверить записи за окно, остатки, отказы и очередь. Старая версия может снова запрашивать чужой телефон и игнорировать новые отказы. Не открывать такие сценарии и не возобновлять старые отправки до безопасного исправления. Не восстанавливать архив поверх работающей БД.
