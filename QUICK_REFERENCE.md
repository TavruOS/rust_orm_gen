# Quick reference

```sh
rust_orm_gen --help
rust_orm_gen generate --output src/db
rust_orm_gen generate --schema app --table customers --output src/db
rust_orm_gen generate --output src/db --check
rust_orm_gen generate --output src/db --force
rust_orm_gen generate --ssl-root-cert /path/to/ca.pem --output src/db
```

Set DATABASE_URL; verified TLS is the default. Trusted local plaintext needs explicit sslmode=disable. Declare mod db; in your app and add the codec dependencies shown in [Readme.md](Readme.md).

Use NewRow for create; defaults and generated fields are supplied by PostgreSQL. Keep application edits outside generated files. --check never writes; --force explicitly replaces changed output and cleans stale managed files.

[Working demo](examples/README.md) · [Development tests](DEVELOPMENT_SETUP.md) · [Compatibility changes](CHANGELOG.md)
