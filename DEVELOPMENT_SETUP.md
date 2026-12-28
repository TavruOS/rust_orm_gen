# Development

Use stable Rust. Linux native TLS builds need OpenSSL development headers and pkg-config; other platforms use native-tls platform support. Clone https://github.com/TavruOS/rust_orm_gen and run:

```sh
cargo fmt --all -- --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked --all-targets
```

Ignored live tests require a disposable PostgreSQL superuser fixture. They create/drop schemas, tables, and a role. Never use a real application database.

With Docker and OpenSSL installed:

```sh
bash scripts/test-postgres-discovery.sh
```

The script starts PostgreSQL 17 on a random loopback port, creates a private CA and localhost certificate, enables server TLS, and removes the container/certificates on exit. It runs all live metadata/discovery/transaction/migration tests, standalone generated-client tests, full CLI demo/regeneration tests, and TLS trust/hostname rejection tests.

To use another disposable fixture, set DATABASE_URL and TEST_DATABASE_URL with explicit sslmode=disable, TEST_TLS_DATABASE_URL with host localhost and sslmode=require, and TEST_TLS_ROOT_CERT to its private CA certificate; its server certificate must contain SAN localhost only. Then run:

```sh
cargo test --locked --all-targets -- --ignored --test-threads=1
```

CI exercises PostgreSQL 16, 17, and 18 with the same private-CA fixtures. Other platforms need separate qualification. See [examples](examples/README.md) for the runnable application and [user evaluation](USER_EVALUATION.md) for adoption validation.

GitHub Pages publishes main:/docs. Preview docs/ with a static HTTP server. Version tags publish through [Trusted Publishing](RELEASING.md); manual Release runs verify the setup without publishing.

## VS Code designer

See [the extension guide](vscode/README.md) for source/VSIX installation and Node.js 24 development checks. The reusable `designer.yml` workflow runs extension unit tests, browser interactions, a real VS Code host, PostgreSQL migration/import tests, and VSIX packaging alongside the Rust matrix. Its artifact is `rust-orm-designer-vsix`.
