#!/usr/bin/env bash
# Checks the "valid" fixtures against real Apache httpd builds with Docker:
#   - kitchen-sink.conf with `httpd -t` on the official httpd:2.4 image
#   - every test/fixtures/htaccess/*/.htaccess served with AllowOverride All (must answer 200)
#   - the stock configs of debian:stable, ubuntu:24.04 and rockylinux:9 with `apachectl -t`
#     (installed fresh in each container, so this also shows when a distribution changes them)
# Usage: scripts/check-with-httpd.sh
set -euo pipefail
cd "$(dirname "$0")/.."
FIXTURES="$PWD/test/fixtures"
HTTPD_MODULES="rewrite headers expires deflate filter mime_magic negotiation setenvif include autoindex env brotli proxy proxy_http proxy_fcgi proxy_balancer proxy_wstunnel lbmethod_byrequests slotmem_shm macro version status auth_basic authn_file logio"

echo "== httpd:2.4: kitchen-sink.conf and .htaccess files"
docker run --rm --network none -v "$FIXTURES:/fixtures:ro" httpd:2.4 bash -euo pipefail -c "
  C=/usr/local/apache2/conf/httpd.conf
  for m in $HTTPD_MODULES; do sed -i \"s/^#\(LoadModule \${m}_module\)/\1/\" \$C; done
  sed -i 's/AllowOverride None/AllowOverride All/g; s#^ErrorLog .*#ErrorLog logs/error_log#' \$C
  echo 'ServerName localhost' >> \$C
  touch /usr/local/apache2/conf/htpasswd
  cp \$C /tmp/kitchen.conf && echo 'Include /fixtures/kitchen-sink.conf' >> /tmp/kitchen.conf
  httpd -t -f /tmp/kitchen.conf
  for d in /fixtures/htaccess/*/; do n=\$(basename \$d); mkdir -p /usr/local/apache2/htdocs/\$n; cp \$d.htaccess /usr/local/apache2/htdocs/\$n/; echo ok > /usr/local/apache2/htdocs/\$n/index.html; done
  httpd -k start; sleep 1
  status=0
  for d in /fixtures/htaccess/*/; do
    n=\$(basename \$d)
    exec 3<>/dev/tcp/127.0.0.1/80; printf 'GET /%s/index.html HTTP/1.0\r\nHost: localhost\r\n\r\n' \$n >&3
    line=\$(head -1 <&3); exec 3>&-
    echo \"\$n: \$line\"; case \"\$line\" in *' 200 '*) ;; *) status=1 ;; esac
  done
  if grep -i '.htaccess' /usr/local/apache2/logs/error_log; then status=1; fi
  exit \$status
"

check_distro() {
  local image=$1 install=$2 test=$3
  echo "== $image"
  docker run --rm --network host -e DEBIAN_FRONTEND=noninteractive "$image" bash -euo pipefail -c "( $install ) >/dev/null 2>&1; $test"
}
check_distro debian:stable "apt-get update -qq && apt-get install -y -qq apache2 && a2enmod -q ssl rewrite headers && a2ensite -q default-ssl" "apache2ctl -t"
check_distro ubuntu:24.04 "apt-get update -qq && apt-get install -y -qq apache2 && a2enmod -q ssl rewrite headers && a2ensite -q default-ssl" "apache2ctl -t"
check_distro rockylinux:9 "dnf install -y -q httpd mod_ssl && /usr/libexec/httpd-ssl-gencerts" "httpd -t"
