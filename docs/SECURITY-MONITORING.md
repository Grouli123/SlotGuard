# Локальный мониторинг и односторонний отчёт

Установку выполняет root после согласования. Нужны python3, systemd, curl, openssl, Docker CLI, age и procfs. Закрытые каталоги только root, группа каталога отчётов должна совпадать с фактическим GID node внутри контейнера с учётом user namespaces. Ниже пример для 1000 без переназначения. Проверить отсутствие ссылок и посторонних файлов до установки. Сохранить прежние версии при обновлении.

```bash
cd "$R/src"
install -d -o root -g root -m 700 /var/lib/slotguard-private /etc/slotguard /var/backups/slotguard
install -d -o root -g 1000 -m 2750 /var/lib/slotguard-report
install -d -o root -g root -m 755 /usr/local/lib/slotguard
install -m 700 scripts/{host_monitor.py,local_signals.py,backup-evidence.py,one-host-backup.sh} /usr/local/lib/slotguard/
python3 -I /usr/local/lib/slotguard/local_signals.py --dry-run
systemd-analyze verify ops/systemd/*.service ops/systemd/*.timer
install -m 644 ops/systemd/slotguard-* /etc/systemd/system/
systemctl daemon-reload
systemctl start slotguard-report.service
stat -c '%u %g %a %s' /var/lib/slotguard-report/status.json
systemctl enable --now slotguard-report.timer
```

Должны быть 0, согласованная группа, 640, до 8192 байт и обновление через минуту. Только каталог отчётов монтируется read-only. Выставить SHIELD_HOST_REPORT=/run/slotguard/status.json и SHIELD_BACKUP_STATUS_FILE=/run/slotguard/backup.json. Отчёт проверяется при чтении, срок 180 секунд. В панели проверить показатели памяти, CPU, диска, inode и числа TCP-соединений, контейнеры, SSH, Nginx и сертификаты. Запросы к веб-узлам идут через loopback. Успех SSH означает активную службу, не проверку всех параметров. Служба хоста использует фиксированный docker ps, доступ к Docker всё равно привилегированный. Не монтировать сокет в приложение. Проверить systemctl --failed локально при отсутствии отчёта. Повторить запуск после ручного восстановления.

## Дополнительные сигналы

Служба signals отдельно получает CAP_NET_ADMIN для чтения nft и возможности для снижения привилегий apt. Не включать без проверки кода, прав каталогов и поддержки sandbox systemd. Сначала проверить INPUT, OUTPUT, FORWARD и маршруты вручную. Только после этого зафиксировать отпечаток проверенного набора. Не обновлять автоматически после расхождений.

```bash
set -o pipefail
umask 077
D=/var/lib/slotguard-private
test ! -e "$D/firewall.sha256"
LC_ALL=C nft -s list ruleset | sha256sum | cut -d' ' -f1 >"$D/firewall.sha256"
systemctl start slotguard-signals.service
systemctl enable --now slotguard-signals.timer
```

Проверка каждые пять минут. Изменения Docker или временные правила Fail2Ban могут дать предупреждение. При iptables legacy, отсутствии эталона или недоступности nft вывод не подтверждает сетевую защиту. Для apt используется только имитация upgrade с кэшем до суток. Это не сканер CVE. Состояния WAF и vulnerabilities требуют отдельного доверенного локального источника, автоматического подтверждения нет. Контракт в закрытом каталоге — обычный root-файл 0600 с одним ok, warning или failed после выполненной проверки, срок WAF и firewall 10 минут, обновления и целостность 26 часов, уязвимости 7 суток. Не создавать вручную положительные маркеры без результата.

После [настройки копий](BACKUP-RECOVERY.md) и [проверки целостности](FILE-INTEGRITY.md) включить соответствующие таймеры. Подготовить symlink включения таймера integrity до фиксации эталона. Контроль через `systemctl list-timers 'slotguard-*'`. Для отката остановить и отключить только добавленные таймеры через `systemctl disable --now slotguard-{report,signals,backup,integrity}.timer`, дождаться завершения запущенных работ. Вернуть сохранённые unit-файлы и daemon-reload. Архивы и эталон сохранить.

Общий журнал Shield сохраняет изменения и восстановления. Путь от события до оповещения проверить на стенде с отключением тестового источника и возвратом. Действия администратора доступны только через защищённую панель. Устаревший отчёт не гарантирует завершения отдельных инцидентов. Не передаются имена процессов, адреса соединений, команды и содержимое файлов. Контроль аномалий по ресурсам и изменениям не определяет автоматически вредоносный процесс. При полном отключении VPS ежедневная сводка тоже прекращается.
