#!/bin/sh
set -eu
cd "$(dirname "$0")"
umask 077
fail() { echo "Portiva: $*" >&2; exit 1; }
command -v curl >/dev/null || fail "Install curl first."
mode=${PORTIVA_MODE:-}
if [ -f data/runtime ]; then
  saved=$(cat data/runtime)
  [ "${mode:-$saved}" = "$saved" ] || fail "This directory already uses $saved."
  mode=$saved
  [ -s .env ] || fail "Restore your original .env before starting."
fi
if [ -z "$mode" ]; then
  if command -v docker >/dev/null; then mode=docker; else mode=native; fi
fi
case "$mode" in
  docker)
    docker compose version >/dev/null 2>&1 || fail "Install Docker Compose v2."
    docker info >/dev/null 2>&1 || fail "Start Docker and try again."
    ;;
  native)
    for cmd in node npm initdb pg_ctl pg_dump pg_restore; do
      command -v "$cmd" >/dev/null || fail "Install Docker with Compose, or Node.js 22+ and PostgreSQL 16 (missing $cmd)."
    done
    node -e 'process.exit(Number(process.versions.node.split(".")[0])<22?1:0)' || fail "Node.js 22+ required."
    [ "$(id -u)" != 0 ] || fail "Run native mode as an unprivileged user."
    [ ! -f .env ] || [ -f data/runtime ] || fail "Existing .env detected. Use your original startup method or a fresh directory."
    ;;
  *) fail "PORTIVA_MODE must be native or docker." ;;
esac
mkdir -p data
if [ ! -f .env ]; then
  [ ! -d data/postgres ] || fail "Restore your original .env."
  random_hex() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }
  key=$(random_hex); pass=$(random_hex); code=$(random_hex)
  [ "${#key}:${#pass}:${#code}" = 64:64:64 ] || fail "Unable to create secure keys."
  (set -C; printf 'PORTIVA_KEY=%s\nPGPASSWORD=%s\nSETUP_CODE=%s\n' "$key" "$pass" "$code" > .env)
  echo "Save a private backup of .env. You need its key to restore backups."
fi
printf '%s\n' "$mode" > data/runtime
read_setting() { sed -n "s/^$1=//p" .env | head -n 1; }
unset PORTIVA_KEY PGPASSWORD SETUP_CODE
base=http://127.0.0.1:3000
if [ "$mode" = docker ]; then
  docker compose up -d --build --wait --wait-timeout 180
else
  export LC_ALL=C PGHOST=127.0.0.1 PGPORT=55432 PGUSER=postgres PORTIVA_DEDICATED_CLUSTER=yes
  export PUBLIC_DB_HOST=127.0.0.1:55432 HOST=127.0.0.1 PORT=3000
  unset PGHOSTADDR PGSERVICE PGOPTIONS
  node -e 'const net=require("node:net"); for(const port of [3000,55432]){const s=net.createServer();s.on("error",()=>{console.error("Port unavailable:",port);process.exitCode=1});s.listen(port,"127.0.0.1",()=>s.close())}'
  if [ ! -f node_modules/pg/package.json ] || ! cmp -s package-lock.json node_modules/.portiva-lock; then
    npm ci --ignore-scripts --no-audit --no-fund
    cp package-lock.json node_modules/.portiva-lock
  fi
  if [ ! -f data/postgres/PG_VERSION ]; then
    read_setting PGPASSWORD | initdb -D data/postgres -E UTF8 -U postgres -A scram-sha-256 --pwfile=/dev/stdin
  fi
  pg_ctl -D data/postgres -l "$PWD/data/postgres.log" -o "-h 127.0.0.1 -p 55432 -k ''" start
  cleanup() {
    if [ -n "${pid:-}" ]; then kill "$pid" 2>/dev/null || true; fi
    pg_ctl -D data/postgres -m fast stop
  }
  trap cleanup EXIT
  trap 'exit 0' INT TERM HUP
  node -e 'require("node:fs").rmSync("data/control.sock",{force:true})'
  PORTIVA_NATIVE=1 node --env-file=.env server.js &
  pid=$!
fi
attempt=0
while ! curl -fsS --max-time 2 "$base/health" 2>/dev/null | grep -q '"ok":true'; do
  if [ "$mode" = native ]; then kill -0 "$pid" 2>/dev/null || fail "Server exited."; fi
  attempt=$((attempt+1))
  [ "$attempt" -lt 60 ] || fail "Health check timed out. Check the server logs."
  sleep 1
done
url=$base/console
session=$(curl -fsS --max-time 5 "$base/api/session")
if echo "$session" | grep -q '"setup":true'; then
  url=$base/setup
  printf '\nFirst setup code (paste into the wizard):\n%s\n' "$(read_setting SETUP_CODE)"
fi
printf '\nPortiva is ready at %s\n' "$url"
if [ -z "${SSH_CONNECTION:-}" ] && [ "${PORTIVA_OPEN:-1}" = 1 ]; then
  case "$(uname)" in
    Darwin) open "$url" || true ;;
    Linux) if [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then xdg-open "$url" >/dev/null 2>&1 & fi ;;
  esac
fi
if [ "$mode" = native ]; then
  echo "Press Ctrl+C to stop Portiva."
  wait "$pid"
  pid=
else
  echo "Stop with docker compose stop."
fi
