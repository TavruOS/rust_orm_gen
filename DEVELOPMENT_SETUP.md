# Development

Use stable Rust. Clone https://github.com/TavruOS/rust_orm_gen and run:

```sh
cargo fmt --all -- --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked --all-targets
```

The ordinary suite does not need a database. Ignored tests need an isolated disposable PostgreSQL instance with a superuser fixture account. The catalog fixture creates/drops `discovery_a`, `discovery_b`, and `analytics_catalog_reader`; other tests create/drop application and migration fixtures. Never point tests at a real application database.

With Docker running:

```sh
bash scripts/test-postgres-discovery.sh
```

The script creates a temporary PostgreSQL 17 container on a random loopback port and removes it on exit. To use a separate disposable instance:

```sh
export TEST_DATABASE_URL='postgres://fixture:fixture_password@localhost:5432/fixture'
export DATABASE_URL="$TEST_DATABASE_URL"
cargo test --locked --all-targets -- --ignored --test-threads=1
```

CI runs formatting, Clippy, ordinary tests, and database tests against PostgreSQL 16, 17, and 18. Other versions/platforms need separate qualification.

See [Readme.md](Readme.md) for connection/TLS requirements. Preview the site by serving `docs/` with a static HTTP server. GitHub Pages publishes `main:/docs`.
