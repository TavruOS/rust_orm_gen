#!/usr/bin/env bash
set -euo pipefail
cert_dir=${1:?Usage: create-tls-fixture.sh DIRECTORY}
mkdir -p "$cert_dir"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -sha256 -subj /CN=orm-fixture-ca -keyout "$cert_dir/ca.key" -out "$cert_dir/ca.crt" >/dev/null 2>&1
openssl req -new -newkey rsa:2048 -nodes -subj /CN=localhost -keyout "$cert_dir/server.key" -out "$cert_dir/server.csr" >/dev/null 2>&1
printf '%s\n' 'subjectAltName=DNS:localhost' 'extendedKeyUsage=serverAuth' > "$cert_dir/server.ext"
openssl x509 -req -in "$cert_dir/server.csr" -CA "$cert_dir/ca.crt" -CAkey "$cert_dir/ca.key" -CAcreateserial -days 1 -sha256 -extfile "$cert_dir/server.ext" -out "$cert_dir/server.crt" >/dev/null 2>&1
chmod 600 "$cert_dir/ca.key" "$cert_dir/server.key"
openssl verify -CAfile "$cert_dir/ca.crt" "$cert_dir/server.crt"
