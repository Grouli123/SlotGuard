# SlotGuard — обновление расписания на VPS Beget

План рассчитан на Linux, Bash, Docker Compose v2 из этого репозитория, PostgreSQL 16 в сервисе postgres и статическую админку за HTTPS. Работайте после согласования окна обслуживания. Команды приведены для одной сессии. При любой ошибке остановите переход к следующему шагу. Серверные пути и способ запуска клиентских ботов зависят от установки.

## 1. Инвентаризация

В панели Beget проверьте доступ к консоли восстановления, свободное место и возможность создания снимка VPS. Создайте снимок до работ. Отдельно сохраните дамп и конфигурацию вне VPS в зашифрованном хранилище. Снимок не заменяет дамп.

Из действующего каталога Compose проверьте конфигурацию без вывода секретов.

```bash
set -euo pipefail
umask 077
ROOT=$PWD
docker compose ls
docker compose ps
docker compose config --services
df -h
git status --short
git rev-parse HEAD
docker compose exec -T backend node -p 'Intl.DateTimeFormat().resolvedOptions().timeZone'
docker compose exec -T backend npx prisma migrate status
docker compose exec -T postgres psql -U slotguard -d slotguard -c 'SELECT current_database(), version()'
```

Сверьте проект, имена сервисов, пользователя и БД, путь к тому pgdata, каталог админки из конфигурации прокси и порт health. Если используются другой проект (-p), дополнительные файлы (-f), внешний PostgreSQL, PM2 или systemd вместо Compose, адаптируйте команды до начала работ. Не запускайте второй экземпляр с теми же токенами. Запишите активные службы Telegram, MAX и VK, каналы вебхуков, состояние таймеров и способ их перезапуска. Клиентский Telegram-бот запускается отдельно от ядра.

Проверьте, что предыдущие 14 миграций применены, последняя — 20261021120000_blocked_contacts. При расхождении сначала проверьте все промежуточные миграции на копии базы. Для этого релиза ожидается только 20261213000000_schedule. Она добавляет schedule_rules и schedule_closures с внешними ключами к masters. Действующие записи не переписываются. Автопродление изначально выключено.

## 2. Сохранение текущего выпуска

Пример предполагает чистый Git-каталог без локальных правок отслеживаемых файлов и отдельный каталог статической админки. Подставьте реальный путь. Не направляйте ADMIN на корень сайта, общий каталог или символьную ссылку. Для схемы releases/current сохраните текущую цель и переключайте ссылку штатным механизмом. Сохраняйте копии за пределами web-root и дерева проекта.

```bash
ADMIN=/var/www/slotguard-admin
test -f "$ADMIN/index.html" && test ! -L "$ADMIN" || exit 1
test -f .env
test -f backend/.env
git diff --quiet
git diff --cached --quiet
STAMP=$(date +%Y%m%d-%H%M%S)
BACKUP="$HOME/slotguard-backups/$STAMP"
mkdir -p "$BACKUP"
chmod 700 "$BACKUP"
git rev-parse HEAD > "$BACKUP/old.sha"
docker inspect -f '{{.Image}}' "$(docker compose ps -q backend)" > "$BACKUP/image.id"
docker inspect -f '{{.Config.Image}}' "$(docker compose ps -q backend)" > "$BACKUP/image.name"
docker image tag "$(cat "$BACKUP/image.id")" "slotguard-backup:$STAMP"
docker image save "slotguard-backup:$STAMP" | gzip > "$BACKUP/backend.tar.gz"
tar --exclude=.git --exclude=node_modules -czf "$BACKUP/project.tgz" -C "$ROOT" .
tar -czf "$BACKUP/admin.tgz" -C "$ADMIN" .
docker inspect -f '{{range .Mounts}}{{println .Source .Destination}}{{end}}' "$(docker compose ps -q postgres)" > "$BACKUP/mounts"
```

Проверьте наличие .env, backend/.env, admin/.env*, site/config.js и файлов переопределения Compose в архиве. Сохраните также внешние EnvironmentFile, настройки PM2/systemd, файлы прокси и все каталоги сертификатов вместе с ключами, ссылками и параметрами продления. Пример для nginx и Certbot при наличии обоих каталогов приведён ниже. Для Caddy сохраните его конфигурацию и хранилище данных, включая Docker-том, если он используется.

```bash
sudo tar --acls --xattrs -czf - /etc/nginx /etc/letsencrypt /etc/systemd/system > "$BACKUP/host.tgz"
```

Не отправляйте архивы, дамп, логи и вывод docker compose config в GitHub или чат. Не подменяйте .env примерами. Не меняйте POSTGRES_PASSWORD, JWT_SECRET, CSRF_SECRET, ключи каналов, токены, URL вебхуков, CORS, настройки буферов и TZ. Сравните время в админке, календаре и уведомлениях с контрольной записью. Если сервер использует UTC, а бизнес работает по Москве, отдельно согласуйте переход. Изменение TZ во время обновления может сместить отображение дат.

## 3. Сборка до остановки сервиса

Используйте проверенный SHA из GitHub. По умолчанию git fetch только получает ветку. Сверьте SHA и просмотрите изменения относительно установленной версии. При наличии посторонних изменений или расхождении конфигурации остановитесь.

```bash
git fetch origin refs/heads/schedule-management
NEW=$(git rev-parse FETCH_HEAD)
echo "$NEW"
git diff --stat HEAD "$NEW"
git diff HEAD "$NEW" -- docker-compose.yml backend/prisma/migrations
git switch --detach "$NEW"
docker compose build backend
(cd admin && npm ci && npm run build)
test -s admin/dist/index.html
```

Для сборки админки используйте Node.js 22.12+ либо 24 и существующий VITE_API_BASE_URL с суффиксом /api. Если он задаётся при сборке, передайте тот же адрес. Не помещайте серверные ключи в VITE_*. Проверьте, что сборка не публикуется напрямую в действующий каталог. Если admin/dist обслуживается напрямую, собирайте во временный каталог через npm run build -- --outDir с отдельным путём и скорректируйте шаг публикации. Статический сайт в этом выпуске обновлять не требуется.

## 4. Консистентная копия и проверка восстановления

Переведите входящий трафик в режим обслуживания штатным способом. Приостановите фоновые процессы записи и клиентских ботов, сохраните список остановленных служб. Остановите только backend. Базу оставьте запущенной. Не выполняйте down -v, volume prune, migrate reset, db push или seed.

```bash
docker compose stop backend
pg() { docker compose exec -T postgres "$@"; }
counts='SELECT (SELECT count(*) FROM clients), (SELECT count(*) FROM bookings), (SELECT count(*) FROM time_slots), (SELECT count(*) FROM admins);'
pg psql -XAt -v ON_ERROR_STOP=1 -U slotguard -d slotguard -c "$counts" > "$BACKUP/counts"
pg pg_dump -U slotguard -d slotguard -Fc > "$BACKUP/slotguard.dump"
test -s "$BACKUP/slotguard.dump"
pg pg_restore -l < "$BACKUP/slotguard.dump" > "$BACKUP/contents"
(cd "$BACKUP" && sha256sum *.tgz backend.tar.gz slotguard.dump | sort -u > SHA256SUMS && sha256sum -c SHA256SUMS)
CHECK="restore_$(date +%s)"
pg createdb -U slotguard "$CHECK"
pg pg_restore --exit-on-error --no-owner --no-acl -U slotguard -d "$CHECK" < "$BACKUP/slotguard.dump"
pg psql -XAt -v ON_ERROR_STOP=1 -U slotguard -d "$CHECK" -c "$counts" | diff - "$BACKUP/counts"
```

Проверочная БД содержит персональные данные. Ограничьте доступ, убедитесь в наличии места для второй копии и удалите только проверочную БД после приёмки по регламенту хранения. Сохраните имя CHECK. До продолжения подтвердите внешнюю копию и совпадение контрольных сумм. При сбое до миграции можно снова запустить старый контейнер командой docker compose start backend.

## 5. Миграция и запуск

```bash
docker compose run --rm --no-deps backend npx prisma migrate deploy
docker compose run --rm --no-deps backend npx prisma migrate status
pg psql -XAt -v ON_ERROR_STOP=1 -U slotguard -d slotguard -c "$counts" | diff - "$BACKUP/counts"
docker compose up -d --no-deps --no-build backend
docker compose ps
curl --retry 10 --retry-connrefused --retry-delay 2 -fsS http://127.0.0.1:3000/health
docker compose logs --tail=60 backend
```

Dockerfile повторяет migrate deploy при старте. При актуальной схеме это безопасно. При ошибке миграции не перезапускайте контейнер циклически. Проверьте состояние _prisma_migrations и журнал. Не отмечайте неудачную миграцию применённой вручную.

Для отдельного каталога со статикой опубликуйте ресурсы перед index.html. Сохраните права чтения для пользователя веб-сервера. Старые ресурсы оставьте до завершения приёмки.

```bash
sudo rsync -r --exclude=/index.html --chmod=D755,F644 admin/dist/ "$ADMIN/"
sudo install -m 644 admin/dist/index.html "$ADMIN/index.next"
sudo mv "$ADMIN/index.next" "$ADMIN/index.html"
```

Проверьте HTTPS, вход и 2FA, существующие записи, дату и время, доступность услуг и отсутствие ошибок в логах. Возобновите ранее остановленные службы по одной и снимите режим обслуживания. Убедитесь, что сайт, Telegram, MAX и VK показывают одинаковые интервалы для одной услуги. Не создавайте фиктивных записей в рабочей базе. Следите за ошибками продления после пятой минуты следующего часа. Не меняйте сертификаты и не регистрируйте вебхуки заново.

## 6. Откат

Снова закройте трафик и остановите фоновые процессы. При наличии новых данных сначала сделайте ещё один дамп под другим именем. Для обычного отката сохраните текущую БД вместе с двумя новыми таблицами. Старый код не учитывает исключения при повторной генерации, поэтому до возврата новой версии не генерируйте окна поверх закрытых дат. Откат программы не отменяет уже выполненные изменения расписания.

```bash
docker compose stop backend
git switch --detach "$(cat "$BACKUP/old.sha")"
docker image inspect "slotguard-backup:$STAMP" >/dev/null || gzip -dc "$BACKUP/backend.tar.gz" | docker image load
IMAGE=$(cat "$BACKUP/image.name")
test -n "$IMAGE"
docker image tag "slotguard-backup:$STAMP" "$IMAGE"
docker compose up -d --no-deps --no-build --pull never backend
sudo tar -xzf "$BACKUP/admin.tgz" -C "$ADMIN"
curl --retry 10 --retry-connrefused --retry-delay 2 -fsS http://127.0.0.1:3000/health
```

При незавершённой миграции старый CMD может также остановиться на migrate deploy. До разбора состояния запускайте проверенный старый образ с временным переопределением command на ["node","dist/index.js"] только после проверки совместимости схемы.

Восстановление данных требуется только при подтверждённом повреждении. Не перезаписывайте рабочую базу дампом. Восстановите его в отдельную БД по шагу 4, сравните клиентов, брони, статусы, отмены и настройки после времени копии. Перенесите более поздние изменения под контролем администратора БД. Получите отдельное согласование переключения. Для штатного Compose с жёстко заданным именем slotguard после остановки всех подключений можно сохранить исходную БД под новым именем и переключить проверенную копию.

```bash
OLDDB="slotguard_saved_$(date +%s)"
pg psql -X -v ON_ERROR_STOP=1 -U slotguard -d postgres -v olddb="$OLDDB" -v restored="$CHECK" <<'SQL'
ALTER DATABASE slotguard RENAME TO :"olddb";
ALTER DATABASE :"restored" RENAME TO slotguard;
SQL
```

Если вторая команда не прошла, верните OLDDB имя slotguard до запуска приложения. Для обратного переключения остановите подключения, переименуйте текущую slotguard в другое свободное имя и верните OLDDB исходное имя. Не удаляйте исходную БД. Повторите проверки раздела 5 перед открытием трафика.

## 7. Проверка на изолированном стенде

В backend после npm ci и npx prisma generate укажите DATABASE_URL на пустой локальный одноразовый PostgreSQL с хостом 127.0.0.1 и параметром ?schema=schedule_test. Используйте отдельный JWT_SECRET и стандартные буферы. Выполните npx prisma migrate deploy, затем node --import tsx scripts/test-schedule.ts. Тест создаёт синтетические данные и требует пустой схемы при каждом запуске. Для проверки текстов выполните node --import tsx scripts/check-site-content.ts.

Открытие добавляет интервалы без перезаписи существующих. Отпуск в шаблоне пропускает даты при генерации. Для закрытия существующих и будущих окон используйте «Закрыть время». При наличии активной брони или буфера отклоняется вся операция. После снятия исключения вручную откройте нужное время. Продление проверяется при запуске и ежечасно на пятой минуте, поддерживает выбранный горизонт с учётом сегодняшнего дня и не заполняет заново ранее обработанные даты.
