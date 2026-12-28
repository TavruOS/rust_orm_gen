#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
cert_dir=$(mktemp -d)
container=$(docker run -d --rm -e POSTGRES_USER=orm_fixture -e POSTGRES_PASSWORD=orm_fixture_only -e POSTGRES_DB=orm_fixture -p 127.0.0.1::5432 postgres:17)
trap 'docker rm -f "$container" >/dev/null 2>&1 || true; rm -rf "$cert_dir"' EXIT
ready=false
for attempt in {1..30}; do
  if docker exec "$container" pg_isready -h 127.0.0.1 -U orm_fixture -d orm_fixture >/dev/null 2>&1; then ready=true; break; fi
  sleep 1
done
if [[ "$ready" != true ]]; then echo 'Fixture did not become ready' >&2; exit 1; fi
bash scripts/configure-tls-fixture.sh "$container" "$cert_dir"
binding=$(docker port "$container" 5432/tcp)
port=${binding##*:}
export TEST_DATABASE_URL="postgres://orm_fixture:orm_fixture_only@127.0.0.1:$port/orm_fixture?sslmode=disable"
export DATABASE_URL="$TEST_DATABASE_URL"
export TEST_TLS_DATABASE_URL="postgres://orm_fixture:orm_fixture_only@localhost:$port/orm_fixture?sslmode=require"
export TEST_TLS_ROOT_CERT="$cert_dir/ca.crt"
cargo test --locked --all-targets -- --ignored --test-threads=1
