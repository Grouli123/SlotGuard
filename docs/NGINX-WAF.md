# Nginx и пробный WAF

Сначала `bash "$R/src/scripts/check-nginx.sh"` на тестовой Ubuntu с openssl и nginx. Временный сертификат проверяет синтаксис двух виртуальных хостов. Действующие server_name, root, сертификаты, ACME и маршруты сверить отдельно. Сохранить /etc/nginx в закрытом каталоге. В новом каталоге установить только подготовленные фрагменты.

```bash
test ! -e /etc/nginx/slotguard
install -d -m 755 /etc/nginx/slotguard
install -m 644 "$R"/src/ops/nginx/{admin,site,hooks,common,proxy,http}.conf /etc/nginx/slotguard/
```

В http один раз включить `include /etc/nginx/slotguard/http.conf;`. В существующих HTTPS server сайта и админки вместо пересекающихся location включить соответственно `include /etc/nginx/slotguard/site.conf;` и `include /etc/nginx/slotguard/admin.conf;`. Только в согласованном виртуальном хосте webhook добавить `include /etc/nginx/slotguard/hooks.conf;`. Административный webhook можно исключить до его допуска. Не публиковать backend напрямую. Для www и неизвестных Host использовать отдельные блоки без API. На порту 80 оставить ACME и редирект на фиксированное имя. Проверить TLS 1.2/1.3 также у default_server.

```bash
nginx -t && systemctl reload nginx
for h in lavie-massage.ru admin.lavie-massage.ru; do
  curl -q --noproxy '*' --resolve "$h:443:127.0.0.1" -fsS -o /dev/null -w '%{http_code}\n' "https://$h/"
done
```

Ожидаются 200, отсутствие ошибок CSP в браузере, вход с 2FA и отображение календаря. Проверить сохранность статики и работу CAPTCHA на отдельном стенде с разрешением. Если не совпадают домены, IP прокси, маршруты или лимиты тела 32 KiB, остановить выпуск. Вернуть сохранённые блоки, повторить nginx -t и reload. HSTS включать только после проверки продления и отката HTTPS. Не использовать preload при первом выпуске.

Для логов применять только sg_safe. Убедиться, что нет второго access_log, debug, дампов тел и вывода query в error_log. В серверных блоках при необходимости подавить необработанные ошибки запросов через `error_log /dev/null emerg;` и контролировать статусы по агрегатам. Логи запуска и ACME проверять локально. Проверить `logrotate -d /etc/logrotate.conf` и отсутствие совпадения с nginx/*.log до подключения ops/nginx/logrotate. Учитывать общие IP клиентов и повторную доставку при 429.

## ModSecurity v3 + OWASP CRS

Только изолированный стенд с синтетическими запросами. Использовать пакет модуля для точного ABI Nginx и проверенную локальную копию CRS. Задать CRS_DIR на каталог с crs-setup.conf и rules. Не включать движок дважды.

```bash
test ! -e /etc/modsecurity/slotguard
install -d -m 750 /etc/modsecurity/slotguard
install -m 640 "${CRS_DIR:?}/crs-setup.conf" "$R/src/ops/nginx/detection.conf" /etc/modsecurity/slotguard/
cp -a "$CRS_DIR/rules" /etc/modsecurity/slotguard/
```

В тестовом server при загруженном модуле включить `modsecurity on;` и `modsecurity_rules_file /etc/modsecurity/slotguard/detection.conf;`. Проверить nginx -t. Audit и debug выключены, CRS может писать содержимое в error_log. Не подавать настоящие данные. Проверить поддерживаемую конфигурацию JSON, запись, 2FA, MAX/VK, штатные русские строки, размеры, ложные совпадения и p95. До безопасной агрегации и подтверждения совместимости оставлять WAF выключенным на VPS. Не создавать общий обход для webhook. Откатить обе директивы и проверить конфигурацию. Реальный CRS здесь не запускался.
