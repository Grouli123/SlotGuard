# Beget · контролируемый выпуск и возврат

Команды предназначены для согласованного окна после проверки на изолированной копии. В этой ветке нет трёх дополнительных файлов с сервера. Не заменяйте ими или базовым файлом рабочую конфигурацию. Не используйте git pull в каталоге восстановления.

Перед выпуском проверьте резервную почту. Старый клиентский MAX больше не доставляет оповещения Shield. [Подключение отдельного бота и проверка](MAX-ADMIN.md).

## Этап 4 · исходные параметры

Не переключайте сервер без [решения о допуске](RU-DATA-LOCALIZATION.md). Кандидат 813b224 уже собран по сведениям владельца, сохраните его вместе с ключом. Его образы для этапа 4 не подходят. Новых миграций после 813b224 нет. Предыдущие испытания на Beget не заменяют проверку нового SHA. Команды для владельца после согласования. Перед началом задайте SHA из опубликованного отчёта, CHECKOUT, BACKUP_MARKER, SHIELD_CERT_FILE и VITE_API_BASE_URL по текущей схеме проксирования. Для российского изолированного сборщика вместо доступа с VPS подготовьте проверенный checkout и локальные зеркала. Сборку и загрузку пакетов выполняйте без доступа к окружению production.

```bash
LIVE=/opt/SlotGuard-recovery
ADMIN=/var/www/lavie/admin
SITE=/var/www/lavie/site
EXPECTED_VOLUME=slotguard_pgdata
PRIVATE=/opt/slotguard-updates
PREVIOUS="$PRIVATE/security-shield-813b2241cf72f33097f4c5b61db943eb51557a96/shield.env"
test -f "$PREVIOUS" && test ! -L "$PREVIOUS" || exit 1
```

## 1. Подготовка
Задайте в Bash абсолютные пути LIVE к рабочему каталогу, CHECKOUT к отдельному чистому клону, ADMIN к каталогу статики админки, PRIVATE к защищённому каталогу вне web-root. Задайте SHA проверенного выпуска из 40 символов, EXPECTED_VOLUME фактического тома PostgreSQL, VITE_API_BASE_URL действующего API админки, SHIELD_CERT_FILE пути к публичному сертификату и BACKUP_MARKER маркеру успешной проверки копии. Никогда не загружайте backend .env в процесс сборки админки.
```bash
set -euo pipefail
umask 077
: "${LIVE:?}" "${CHECKOUT:?}" "${ADMIN:?}" "${PRIVATE:?}" "${EXPECTED_VOLUME:?}" "${VITE_API_BASE_URL:?}"
[[ "$SHA" =~ ^[0-9a-f]{40}$ ]]
git -C "$CHECKOUT" fetch origin security-shield
test "$(git -C "$CHECKOUT" rev-parse FETCH_HEAD)" = "$SHA"
R="$PRIVATE/release-$SHA"
mkdir -m 700 "$R"
mkdir "$R/src"
git -C "$CHECKOUT" archive "$SHA" | tar -xf - -C "$R/src"
cd "$LIVE"
C=(docker compose -p slotguard -f docker-compose.yml -f docker-compose.telegram.yml -f docker-compose.schedule.yml -f docker-compose.timezone.yml)
"${C[@]}" config --quiet
"${C[@]}" ps --services --status running
export EXPECTED_VOLUME SHIELD_CERT_FILE BACKUP_MARKER
bash "$R/src/scripts/check-vps.sh"
```
При REVIEW остановиться и разобрать причину. Скрипт проверяет отдельные признаки. Сверьте вручную UID, CapEff, NoNewPrivs, сети и эффективные правила форвардинга Docker, доверенные прокси, ключи SSH, срок и цепочку TLS по всем доменам. Проверка роли контейнера PostgreSQL не заменяет проверку роли приложения. Отдельно сверьте права на таблицы, отсутствие административных прав у runtime-роли и владельцев файлов. Не выводите полную конфигурацию Compose и Nginx в чат или CI.

## 2. Сохранение и восстановление
До обновления сохраните защищённые копии конфигурации, сертификатов, всех четырёх YAML, переменных окружения, статики и команд старта. Не перезаписывайте исходные файлы. Согласуйте остановку изменяющих данных операций на время контрольной копии и сверки. Все команды ниже выполняйте в той же оболочке.
```bash
for name in backend client-bot; do
  cid=$("${C[@]}" ps -q "$name")
  test -n "$cid"
  old=$(docker inspect -f '{{.Image}}' "$cid")
  docker image tag "$old" "slotguard-$name:before-$SHA"
  printf '%s %s\n' "$name" "$old" >>"$R/previous-images"
done
test -d "$ADMIN" && test ! -L "$ADMIN"
cp -a "$ADMIN" "$R/admin-before"
test -d "$SITE" && test ! -L "$SITE"
cp -a "$SITE" "$R/site-before"
"${C[@]}" exec -T postgres sh -ec 'pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB"' >"$R/before.dump"
test -s "$R/before.dump"
sha256sum "$R/before.dump" >"$R/before.sha256"
```
До передачи выполните [шифрование и проверку на независимом узле в РФ](BACKUP-RECOVERY.md). Не отправляйте открытые файлы за пределы защищённого узла. Проверьте, что POSTGRES_DB и POSTGRES_USER указывают на нужную БД. Перенесите копию по закрытому каналу на отдельный изолированный хост. Выполните [проверку восстановления](BACKUP-RECOVERY.md), сверьте счётчики и историю миграций. До релиза храните подтверждённую шифрованную копию вне VPS. Не копируйте реальные данные на общедоступный стенд.

## 3. Сборка и проверка конфигурации
Соберите два тега из одного Dockerfile, сохранив разные команды сервисов. Используйте Node 24, чистый каталог и действующее значение API. Сверьте наличие дополнительных зависимостей образа и российского CA с действующим выпуском. Если CA установлен внутри старого образа, сначала воспроизведите доверие в новом и перепроверьте TLS на стенде.
```bash
docker build --pull --label "org.opencontainers.image.revision=$SHA" \
  -t "slotguard-backend:$SHA" -t "slotguard-client-bot:$SHA" "$R/src/backend"
( cd "$R/src/admin"; npm ci --ignore-scripts; VITE_DATA_POLICY=RU_STRICT VITE_API_BASE_URL="$VITE_API_BASE_URL" npm run build )
test -s "$R/src/admin/dist/index.html"
```
Перенесите только прежний ключ в новый файл. Скрипт запрещает перезапись, не показывает значения и не генерирует ключ. При ошибке остановитесь. Проверьте права на источник и формат записи в защищённом редакторе.

```bash
python3 "$R/src/scripts/ru-preflight.py" prepare "$PREVIOUS" "$R/shield.env"
```

В новый файл добавьте согласованные параметры [SMTP](RU-SMTP.md), [MAX](MAX-ADMIN.md), ожидаемые ID и резервное копирование. Замените пустую строку RU_APPROVED списком утверждённых имён. Не дублируйте переменные. При отсутствии разрешения на captcha не продолжайте выпуск. Для статуса резервов подключите только каталог свидетельств как read-only volume в backend нового overlay. Существующие .env не меняйте. Проверьте права на закрытые каталоги.

```bash
test "$(stat -c %a "$R/shield.env")" = 600
cat >"$R/new.yml" <<YAML
services:
  backend:
    image: slotguard-backend:$SHA
    env_file: ["$R/shield.env"]
    environment:
      DATA_POLICY: "RU_STRICT"
      TELEGRAM_ENABLED: "false"
    security_opt: ["no-new-privileges:true"]
    cap_drop: ["ALL"]
  client-bot:
    image: slotguard-client-bot:$SHA
    environment:
      DATA_POLICY: "RU_STRICT"
      TELEGRAM_ENABLED: "false"
YAML
cat >"$R/old.yml" <<YAML
services:
  backend:
    image: slotguard-backend:before-$SHA
  client-bot:
    image: slotguard-client-bot:before-$SHA
YAML
N=("${C[@]}" -f "$R/new.yml")
O=("${C[@]}" -f "$R/old.yml")
"${N[@]}" config --quiet
"${O[@]}" config --quiet
"${N[@]}" config --format json 2>/dev/null | python3 "$R/src/scripts/check-compose.py"
"${N[@]}" config --format json 2>/dev/null | python3 "$R/src/scripts/ru-preflight.py" verify "$PREVIOUS" "$R/shield.env"
```
Убедитесь, что имена образов окончательные, timezone Europe/Moscow сохранён, клиент запускает только dist/clientBotRunner.js, backend только ядро, нет второго polling. Сверьте сети, оба env-файла, исходный том, сертификат и внутренний API. Временный пятый файл фиксирует образы релиза поверх четырёх действующих. Сохраните параметры запуска для дальнейших обновлений.

### Подготовка сайта

Сравните изменения публичных файлов с реально работающей версией. Если на VPS есть собственные изменения в этих файлах, сначала объедините их в отдельной копии и протестируйте. Не заменяйте config.js, юридические страницы, контент и ключи данными из Git. Сверьте same-origin /api и действующий клиентский ключ. Публикация этого комплекта требует отдельного согласования. Старый сайт не соблюдает новую политику. Обновите заголовки CSP и кэш в том же окне. На время перехода закройте внешний трафик.

```bash
test ! -e "$SITE.next-$SHA" && test ! -e "$SITE.old-$SHA" || exit 1
cp -a "$SITE" "$SITE.next-$SHA"
for f in index.html policy.js analytics.js site.js widget/slotguard-widget.js; do
  test ! -L "$SITE.next-$SHA/$f" && test ! -L "$SITE.next-$SHA/widget" || exit 1
  install -m 644 "$R/src/site/$f" "$SITE.next-$SHA/$f"
done
cmp -s "$SITE/config.js" "$SITE.next-$SHA/config.js"
```

## 4. Миграция и запуск
Сначала выполнить этот сценарий на копии. Прекратить выпуск при неизвестных, изменённых или неуспешных миграциях. Относительно 60f3337 ожидаются 20261214010000_shield и 20261214020000_shield_max_admin. Относительно 40d17eb только вторая. Команда migrate deploy применит все ожидающие миграции, поэтому до её запуска вручную проверьте список. Для ожидающей миграции status может вернуть 1.
```bash
"${N[@]}" run --rm --no-deps --entrypoint node backend -e 'require("./dist/config").assertSecureConfig()'
if ! "${N[@]}" run --rm --no-deps --entrypoint npx backend --no-install prisma migrate status; then
  echo 'STOP. Review pending migration and database connectivity before proceeding.'
fi
```
До переключения проверить разрешённые каналы, не передавая секретов в терминал. Убедитесь в наличии рабочего независимого канала. На стенде воспроизведите также отказ заблокированных направлений.

```bash
"${N[@]}" run --rm --no-deps --entrypoint node backend -e '
const {allowed,strict}=require("./dist/shield/policy");
const {config}=require("./dist/config");
const {smtpSettings}=require("./dist/shield/smtp");
if(!strict()||allowed("telegram")||!allowed("captcha")||!config.smartCaptchaServerKey?.startsWith("ysc2_")||!smtpSettings()||!smtpSettings(true)) process.exit(1);
console.log("Configuration OK")'
```

После сверки запустить в согласованное окно
```bash
"${N[@]}" run --rm --no-deps --entrypoint npx backend --no-install prisma migrate deploy
"${N[@]}" run --rm --no-deps --entrypoint npx backend --no-install prisma migrate status
"${N[@]}" up -d --no-deps --no-build --pull never backend client-bot
curl -fsS --retry 8 --retry-connrefused --retry-delay 3 http://127.0.0.1:3000/health
"${N[@]}" ps --services --status running
```
Для обычного каталога со статикой, без симлинка и точки монтирования, подготовьте соседний каталог на той же ФС. При нестандартных ACL, SELinux, конфигурации или файлах владельца сначала воспроизведите их в каталоге новой версии. Отдельный каталог сайта и его config.js не трогать.
```bash
test ! -e "$ADMIN.next-$SHA" && test ! -e "$ADMIN.old-$SHA"
cp -a "$R/src/admin/dist" "$ADMIN.next-$SHA"
find "$ADMIN.next-$SHA" -type d -exec chmod 755 {} +
find "$ADMIN.next-$SHA" -type f -exec chmod 644 {} +
test -s "$ADMIN.next-$SHA/index.html"
mv -T "$ADMIN" "$ADMIN.old-$SHA"
mv -T "$ADMIN.next-$SHA" "$ADMIN" || { mv -T "$ADMIN.old-$SHA" "$ADMIN"; exit 1; }
mv -T "$SITE" "$SITE.old-$SHA"
mv -T "$SITE.next-$SHA" "$SITE" || { mv -T "$SITE.old-$SHA" "$SITE"; exit 1; }
```
Проверьте по HTTPS сайт, статику, вход с 2FA, календарь и раздел безопасности. Дождитесь двух циклов, проверьте API и отсутствие обоих polling. Для /api/browser-policy ожидаются captcha=true и maps=analytics=false. Проверьте Network в новом окне без передачи HAR, допущенные MAX, VK, сертификаты, журнал, очередь, поступление тестового письма и подтверждения резервов. Проверьте доступность со второго VPS. Не открывайте трафик при незапланированных соединениях. Полный цикл записи и отправки проверять на синтетическом стенде. Токены старых заявок сайта задним числом не выдаются, отменять такие заявки через администратора.

## 5. Откат приложения
При ошибках остановить выпуск. Версия 60f3337 не знает RU_STRICT. Сначала заблокировать запрещённые исходящие соединения на согласованном сетевом уровне и входящие webhook запрещённых каналов, сверить отсутствие опроса. При невозможности изоляции оставить режим обслуживания. Не возвращать трафик автоматически. Согласуйте переключение при незавершённых событиях. Старый обработчик не понимает очередь, сохраните ключ и данные, сверьте незавершённые события без автоматического повторного ввода. При смене оболочки заново определите LIVE, ADMIN, SHA, R, C и O из разделов 1 и 3. Не повторяйте шаги создания архивов.
```bash
cd "$LIVE"
"${O[@]}" config --quiet
"${O[@]}" up -d --no-deps --no-build --pull never backend client-bot
if test -d "$SITE.old-$SHA"; then
  test ! -e "$SITE.failed-$SHA"
  mv -T "$SITE" "$SITE.failed-$SHA"
  mv -T "$SITE.old-$SHA" "$SITE" || { mv -T "$SITE.failed-$SHA" "$SITE"; exit 1; }
fi
if test -d "$ADMIN.old-$SHA"; then
  test ! -e "$ADMIN.failed-$SHA"
  mv -T "$ADMIN" "$ADMIN.failed-$SHA"
  mv -T "$ADMIN.old-$SHA" "$ADMIN" || { mv -T "$ADMIN.failed-$SHA" "$ADMIN"; exit 1; }
fi
curl -fsS --retry 8 --retry-connrefused --retry-delay 3 http://127.0.0.1:3000/health
```
Сверьте фактические ID образов с previous-images, убедитесь в доступности календаря, входа и отсутствия запрещённых вызовов. Прежняя статика не учитывает ограничения браузера. До снятия режима обслуживания ограничьте сторонние скрипты и фреймы в CSP и подтвердите допустимость конфигурации. Новые таблицы остаются. Восстановление данных является отдельной операцией после оценки потерь с момента копии. Запрещены сброс схемы, seed, удаление томов, перезапись окружения и автоматический возврат БД к старому снимку.
