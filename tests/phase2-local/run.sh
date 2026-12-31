#!/usr/bin/env bash
# Run from the project root as an unprivileged user with PostgreSQL 17 binaries
# on PATH and pg available to Node.js. This script never uses project credentials.
set -euo pipefail
umask 077
test -f migrations/120_account_separation.sql
test -f tests/phase2-local/bootstrap.sql
test "$(id -u)" != 0
command -v initdb >/dev/null
command -v pg_ctl >/dev/null
unset PGHOST PGPORT PGSERVICE PGSERVICEFILE PGUSER PGPASSWORD PGDATABASE PGOPTIONS PGSSLMODE
d=$(mktemp -d)
cleanup(){
  if test -f "$d/db/postmaster.pid"; then pg_ctl -D "$d/db" -m fast -w stop >/dev/null || return 1; fi
  rm -rf -- "$d"
}
trap cleanup EXIT
node -e "process.stdout.write(require('node:crypto').randomUUID())" >"$d/pw"
port=$(node -e "console.log(require('node:crypto').randomInt(32000,49000))")
initdb -D "$d/db" -E UTF8 --locale=C --auth-local=reject --auth-host=scram-sha-256 --pwfile="$d/pw" -U postgres >/dev/null
printf "listen_addresses='127.0.0.1'\nunix_socket_directories=''\nport=%s\ntimezone='UTC'\n" "$port" >> "$d/db/postgresql.conf"
pg_ctl -D "$d/db" -l "$d/server.log" -w start >/dev/null
node tests/phase2-local/run.cjs "$d" "$port"
