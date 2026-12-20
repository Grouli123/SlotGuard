#!/usr/bin/env bash
# Synthetic TLS and scratch paths only.
set -euo pipefail
umask 077
root=$(realpath "$(dirname "$0")/../ops/nginx")
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
cd "$tmp"
for file in http common site admin hooks proxy;do
 sed -e "s|/etc/nginx/slotguard|$tmp|g" -e "s|/var/log/nginx|$tmp|g" "$root/$file.conf" >"$file.conf"
done
sed -e "s|/etc/letsencrypt/live/captcha.lavie-massage.ru/fullchain.pem|$tmp/cert|g" \
    -e "s|/etc/letsencrypt/live/captcha.lavie-massage.ru/privkey.pem|$tmp/key|g" \
    -e 's/listen 80;/listen 127.0.0.1:18080;/' -e 's/listen 443 ssl;/listen 127.0.0.1:19443 ssl;/' \
    "$root/captcha.conf" >captcha.conf
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost -out cert -keyout key 2>/dev/null
cat >nginx.conf <<CONF
pid $tmp/nginx.pid;
error_log $tmp/error.log;
events {}
http {
 access_log off;
 client_body_temp_path $tmp/b;
 proxy_temp_path $tmp/p;
 fastcgi_temp_path $tmp/f;
 uwsgi_temp_path $tmp/u;
 scgi_temp_path $tmp/s;
 include $tmp/http.conf;
 include $tmp/captcha.conf;
 ssl_certificate $tmp/cert;
 ssl_certificate_key $tmp/key;
 server {listen 127.0.0.1:18443 ssl; server_name lavie-massage.ru; include $tmp/site.conf; include $tmp/hooks.conf;}
 server {listen 127.0.0.1:18443 ssl; server_name admin.lavie-massage.ru; include $tmp/admin.conf;}
}
CONF
nginx -t -e stderr -p "$tmp" -c "$tmp/nginx.conf"
