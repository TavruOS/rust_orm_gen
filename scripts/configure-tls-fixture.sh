#!/usr/bin/env bash
set -euo pipefail
container=${1:?Usage: configure-tls-fixture.sh CONTAINER CERT_DIRECTORY}
cert_dir=${2:?Certificate directory required}
bash "$(dirname "$0")/create-tls-fixture.sh" "$cert_dir"
docker cp "$cert_dir/server.crt" "$container:/tmp/orm-server.crt"
docker cp "$cert_dir/server.key" "$container:/tmp/orm-server.key"
docker exec -u root "$container" chown postgres:postgres /tmp/orm-server.crt /tmp/orm-server.key
docker exec "$container" psql -U orm_fixture -d orm_fixture -v ON_ERROR_STOP=1 \
  -c "ALTER SYSTEM SET ssl = 'on'" \
  -c "ALTER SYSTEM SET ssl_cert_file = '/tmp/orm-server.crt'" \
  -c "ALTER SYSTEM SET ssl_key_file = '/tmp/orm-server.key'" \
  -c 'SELECT pg_reload_conf()'
for attempt in {1..10}; do
  if [[ $(docker exec "$container" psql -U orm_fixture -d orm_fixture -Atc 'SHOW ssl') == on ]]; then exit 0; fi
  sleep 1
done
echo 'TLS fixture did not become ready' >&2
exit 1
