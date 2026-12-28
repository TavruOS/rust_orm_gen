# Run the generated application demo

This is the full database-to-compiling-application workflow. Use a disposable local development database; the SQL creates `codegen_demo` and the demo inserts sample rows. It requires PostgreSQL, psql, stable Rust, and the generator built from this checkout.

```sh
export DATABASE_URL='postgres://user:password@localhost/demo?sslmode=disable'
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f examples/schema.sql
cp examples/demo-app/Cargo.toml.example examples/demo-app/Cargo.toml
cargo run -- generate --schema codegen_demo --output examples/demo-app/src/db
cargo run --manifest-path examples/demo-app/Cargo.toml
```

The example exercises named identity primary keys, a composite key, defaulted fields, nullable email, Decimal values, an array default, and a stored computed field. The application has no rust_orm_gen dependency; it calls the generated functions with its own tokio-postgres Client. Its connection uses NoTls for this trusted local demo. Configure verified TLS in your own remote application.

To check or regenerate after a schema change:

```sh
cargo run -- generate --schema codegen_demo --output examples/demo-app/src/db --check
cargo run -- generate --schema codegen_demo --output examples/demo-app/src/db --force
```

The `cli_postgres` integration test executes this exact schema, app manifest, and application source, then checks schema drift, no-clobber behavior, stale-file cleanup, and private-CA CLI generation.

For in-memory diagram examples, run `cargo run --example visualization_example`. Supported outputs are HTML, JSON, DOT, Mermaid, and PlantUML. See [visualization](../VISUALIZATION_GUIDE.md) for limitations.
