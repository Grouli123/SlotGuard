# Ubuntu • отдельное окно с консолью Beget

Выполняет администратор из действующего сеанса root после проверки входа вторым пользователем по ключу с sudo и восстановления через консоль. Не отключать текущий сеанс. Определения R, LIVE и C приведены в инструкции Beget. Сохраните локально старые файлы, права и состояние служб. Не публикуйте вывод. Команды для Ubuntu с OpenSSH и systemd. Не применять при другом менеджере сети или занятом имени файла.

```bash
umask 077
cd "$R/src/ops/linux"
mkdir -m 700 "$R/os-before"
cp -a /etc/ssh /etc/ufw /etc/sysctl.d "$R/os-before/"
sshd -t && sudo -v
sshd -T | grep -E '^(port|passwordauthentication|permitrootlogin|pubkeyauthentication) '
apt-get -s install fail2ban auditd unattended-upgrades age
test ! -e /etc/ssh/sshd_config.d/00-slotguard.conf
install -m 600 00-slotguard.conf /etc/ssh/sshd_config.d/
sshd -t && sshd -T | grep -E '^(passwordauthentication|permitrootlogin|authenticationmethods) '
```

Требуются no, no и publickey соответственно. Проверьте Match и Include. Только после проверки выполните `systemctl reload ssh` и новый вход со вторым ключом, затем sudo. При отказе из открытого сеанса переместите новый файл в "$R/os-before/disabled-ssh" и выполните `sshd -t && systemctl reload ssh`. Не трогайте ключи. Для администратора нужны отдельная учётная запись, 2FA панели Beget, ограничение доступа к консоли и резервные коды офлайн.

После проверки источников пакетов РФ и согласования окна выполните установку подготовленных пакетов. Сначала проверьте наличие свободной RAM и совместимость auditd. Перед установкой каждого файла убедитесь, что назначение свободно.

```bash
apt-get install fail2ban auditd unattended-upgrades age
install -m 644 sshd.local /etc/fail2ban/jail.d/slotguard.local
fail2ban-client -t && systemctl reload fail2ban
fail2ban-client status sshd >/dev/null
install -m 640 slotguard.rules /etc/audit/rules.d/
augenrules --check
install -m 644 52slotguard /etc/apt/apt.conf.d/
unattended-upgrade --dry-run >"$R/apt-review" 2>&1
awk -F= '{print $1}' 70-slotguard.conf | xargs -n1 sysctl >"$R/sysctl.before"
install -m 644 70-slotguard.conf /etc/sysctl.d/
sysctl -p /etc/sysctl.d/70-slotguard.conf
```

Проверить список обновлений, исключить незапланированные рестарты. После проверки отличий правил и состояния immutable выполнить `augenrules --load` только в согласованное окно. Журнал auditd может содержать персональные данные, держать локально под root с ротацией, без пересылки. При проблеме вынести только добавленные файлы из каталогов, восстановить `sysctl -p "$R/sysctl.before"`, перепроверить Fail2Ban и перезагрузить правила штатно. Не сбрасывать существующие правила.

## Сеть

Сначала инвентаризация слушателей и обоих стеков локально. Получите действующий SSH-порт, проверенные CIDR администраторов включая резервный адрес и перечень существующих разрешений. При динамическом адресе не вводите ограничение до получения резервного доступа. Для UFW на хосте с уже проверенной политикой сначала только предварительный режим.

```bash
ss -lntu >"$R/listeners"
ufw status verbose >"$R/ufw-before"
nft -s list ruleset >"$R/nft-before"
ufw --dry-run allow proto tcp from "${ADMIN_CIDR:?}" to any port "${SSH_PORT:?}"
ufw --dry-run allow 80/tcp
ufw --dry-run allow 443/tcp
ufw --dry-run default deny incoming
python3 egress.py --bridge "${BRIDGE:?}" >"$R/count.nft"
nft -c -f "$R/count.nft"
```

Сверьте IPv6, ACME и ограничения провайдера. При согласовании повторите команды ufw без --dry-run сначала для всех административных адресов и веб-портов, затем политику. Не активировать выключенный UFW без консоли и отдельного плана восстановления. Уже существующий универсальный allow SSH останется в силе. Согласуйте его отдельную замену. Для возврата отменить только добавленные правила через ufw delete с теми же аргументами и вернуть прежнюю политику. Не применять ufw reset.

Docker может обходить INPUT. При nftables добавляйте --bridge для каждого подтверждённого br-идентификатора проекта. Если таблица sg_forward уже существует, остановитесь. После проверки синтаксиса `nft -f "$R/count.nft"` устанавливает только счётчики этой таблицы. Сверьте `nft list table inet sg_forward` и повторите тесты локальной БД, DNS, SMTP, VK, MAX, CAPTCHA. Генератор принимает повторяемый --allow IP,ПОРТ и --enforce-reviewed только для проверенных адресов. До блокировки согласовать обновление адресов, оба стека и атомарную замену своей таблицы через nft -c. Возврат своей новой таблицы через `nft delete table inet sg_forward`. При iptables проверьте DOCKER-USER отдельно, не смешивайте бэкенды без репетиции. Счётчик не защищает INPUT, OUTPUT хоста, DNS прокси Docker или другие мосты. Правила хоста, локальные DNS, NTP, зеркала и маршруты проверяются отдельно. Без их проверки сетевой допуск закрыт.
