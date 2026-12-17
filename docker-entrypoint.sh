#!/usr/bin/env sh
set -eu

APP_VERSION="${APP_VERSION:-dev}"
AUTH_BASE_PATH="${AUTH_BASE_PATH:-https://api.ggang.cloud/v1/auth}"
SCHEDULE_BASE_PATH="${SCHEDULE_BASE_PATH:-https://api.ggang.cloud/v1/core}"
NOTIFY_BASE_PATH="${NOTIFY_BASE_PATH:-https://api.ggang.cloud/v1/notify}"

case "$APP_VERSION" in
  *[!A-Za-z0-9._-]*) echo "APP_VERSION may contain only letters, numbers, dot, underscore, and hyphen" >&2; exit 1 ;;
esac

validate_api_path() {
  case "$2" in
    //*) echo "$1 must not be a protocol-relative URL" >&2; exit 1 ;;
    https://[A-Za-z0-9]*|/*) ;;
    *) echo "$1 must be an HTTPS URL or absolute path" >&2; exit 1 ;;
  esac
  case "$2" in
    *[!A-Za-z0-9.:/_-]*) echo "$1 contains unsupported characters" >&2; exit 1 ;;
  esac
}

validate_api_path AUTH_BASE_PATH "$AUTH_BASE_PATH"
validate_api_path SCHEDULE_BASE_PATH "$SCHEDULE_BASE_PATH"
validate_api_path NOTIFY_BASE_PATH "$NOTIFY_BASE_PATH"

mkdir -p /tmp/html /tmp/nginx/client_temp /tmp/nginx/proxy_temp /tmp/nginx/fastcgi_temp /tmp/nginx/uwsgi_temp /tmp/nginx/scgi_temp
cp -R /usr/share/nginx/html/. /tmp/html/
sed -i "s/data-web-version=\"dev\"/data-web-version=\"$APP_VERSION\"/; s|/ui.js?v=dev|/ui.js?v=$APP_VERSION|" /tmp/html/index.html
sed -i "s|./import-preview.js?v=dev|./import-preview.js?v=$APP_VERSION|; s|./app.js?v=dev|./app.js?v=$APP_VERSION|; s|./availability.js?v=dev|./availability.js?v=$APP_VERSION|; s|./week-review.js?v=dev|./week-review.js?v=$APP_VERSION|; s|./reschedule.js?v=dev|./reschedule.js?v=$APP_VERSION|" /tmp/html/ui.js /tmp/html/reschedule.js

cat > /tmp/html/runtime-config.js <<EOF
window.appConfig = {
  serviceName: "web",
  version: "$APP_VERSION",
  authBasePath: "$AUTH_BASE_PATH",
  scheduleBasePath: "$SCHEDULE_BASE_PATH",
  notifyBasePath: "$NOTIFY_BASE_PATH"
};
EOF
cat /tmp/html/mail-link-refresh.js >> /tmp/html/runtime-config.js

exec nginx -c /etc/nginx/nginx.conf -g 'daemon off;'
