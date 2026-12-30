#!/usr/bin/env bash
# Builds the container image and checks what the tests cannot see: what is inside, how it starts and
# how it stops. Needs Docker. Uses a database of its own and removes it at the end.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 2

image=rental-maintenance-assistant:local
database=rental_image_check
url="postgres://rental:rental@postgres:5432/$database"
failed=0
ok() { printf 'OK    %s\n' "$1"; }
fail() { printf 'FAIL  %s\n' "$1"; failed=1; }
check() { local name="$1"; shift; if "$@"; then ok "$name"; else fail "$name"; fi; }

sql() { docker compose exec -T postgres psql -qtA -U rental -d "${2:-rental}" -c "$1"; }
run() { docker compose --progress quiet --profile app run --no-deps -T -e DATABASE_URL="$url" "$@"; }
cleanup() {
  docker rm -f rental-check-web rental-check-worker >/dev/null 2>&1
  sql "drop database if exists $database with (force)" >/dev/null 2>&1
}
trap cleanup EXIT

echo "Building the image. The first time takes a few minutes."
docker compose --profile app build --quiet migrate || { fail "the image cannot be built"; exit 1; }
docker compose up -d --wait postgres mail >/dev/null 2>&1 || { fail "postgres and mail do not start"; exit 1; }
cleanup
sql "create database $database" || exit 1

inside() { docker run --rm "$image" "$@"; }
check "the app does not run as root" test "$(inside id -u)" != 0
check "the app cannot change its own files" test "$(inside sh -c 'touch /app/x 2>/dev/null && echo yes || echo no')" = no
check "no .env file is inside" test -z "$(inside find /app -name '.env*' -not -path '*/node_modules/*')"
check "the app can read the certificates of the database" inside grep -q "BEGIN CERTIFICATE" /app/rds-ca.pem
check "no source or tests are inside" test "$(inside sh -c 'ls -d /app/src /app/tests /app/scripts 2>/dev/null | wc -l' | tr -d ' ')" = 0

# A server with missing settings has to stop at once and say which one it needs.
output="$(docker run --rm "$image" 2>&1)"; code=$?
check "without settings it stops" test "$code" -eq 1
check "and says what is missing" grep -q APP_ENV <<<"$output"
output="$(docker run --rm -e APP_ENV=production -e DATABASE_URL="$url" "$image" 2>&1)"
check "production refuses the settings of a laptop" grep -q AUTH_SECRET <<<"$output"

check "the migrations run" run --rm migrate
check "and can run again" run --rm migrate
tables="$(sql "select count(*) from pg_tables where schemaname = 'public'" "$database")"
check "the tables exist ($tables)" test "${tables:-0}" -gt 10

run -d --name rental-check-web -p 127.0.0.1:3003:3001 web >/dev/null
run -d --name rental-check-worker worker >/dev/null
status() { curl -s -o /dev/null -m 5 -w '%{http_code}' "http://localhost:3003$1"; }
for _ in $(seq 30); do [ "$(status /api/health)" = 200 ] && break; sleep 1; done
check "the web server answers" test "$(status /api/health)" = 200
check "it reaches the database" test "$(status /api/status)" = 200
check "the test users of development do not exist" test "$(status /api/dev-idp/staff/.well-known/openid-configuration)" = 404
check "the worker runs" grep -q "worker: started" <<<"$(docker logs rental-check-worker 2>&1)"

# A deployment stops the old containers. 0 and 143 mean that they ended by themselves. After 10
# seconds Docker kills them, which gives 137.
for name in web worker; do
  docker stop "rental-check-$name" >/dev/null
  code="$(docker inspect -f '{{.State.ExitCode}}' "rental-check-$name" 2>/dev/null)"
  check "the $name stops by itself (code ${code:-?})" grep -qxE "0|143" <<<"$code"
done

docker image inspect -f 'size  {{.Size}} bytes' "$image"
exit "$failed"
