# Designer checks and documentation captures

Use Node.js 24.5 or newer. Install the test dependencies with `npm ci --ignore-scripts` in `vscode/` and install Chromium with `npx playwright install chromium`.

`npm test` runs the host/model/provider checks. `npm run test:ui` runs headless webview tests; `npm run test:host` runs a separate VS Code extension host (`xvfb-run -a` on headless Linux). The native host test includes real Cargo task success, compiler failure, cancellation and cleanup in a disposable project. Browser tests cover light/dark/high-contrast tokens, font scaling, narrow panes and keyboard focus. Unit/host-harness tests cover abort propagation, late-result suppression, protected write phases and setup guidance. The database regression scripts use their own disposable fixtures and remove them afterward.

## Generated CRUD checks

Run `cargo build --locked --manifest-path ../Cargo.toml`, then `npm run test:crud`. This generates and compiles Rust clients for every provider, exercises composite keys, defaults, exact numerics, binary/temporal codecs and read-only samples, and runs real MariaDB, SQLite, DuckDB, Chroma, Qdrant and Weaviate CRUD lifecycles. Pinecone and Milvus use local HTTP contracts; no hosted account credentials are used. The script owns and removes its database fixtures.

In addition to Docker and the official SQL clients below, this needs the Rust toolchain and a DuckDB 2.0.1 native library matching `duckdb = 1.20001.0`. Set `DUCKDB_LIB_DIR` and `DUCKDB_INCLUDE_DIR` to its extracted library/header directory; on Linux include that directory in `LD_LIBRARY_PATH`. The designer CI workflow downloads the official Linux shared library and verifies its SHA256. This test dependency is not bundled into the VS Code extension.

## Regenerate workflow screenshots

From `vscode/`, build the CLI with `cargo build --release --locked --manifest-path ../Cargo.toml`, then run:

```sh
npm run docs:screenshots
npm run docs:check
```

This requires Docker, OpenSSL, and the official DuckDB, MariaDB and SQLite client executables. They must be on PATH, or set `DUCKDB_CLI`, `MARIADB_CLI` and `SQLITE_CLI` to their paths. `ORM_CLI_PATH` can select a built CLI; otherwise the capture runner uses `../target/release/rust_orm_gen`. Use the Docker context appropriate to your machine (for example `DOCKER_CONTEXT=default`). No hosted database credentials are needed.

The runner serves the current webview on an ephemeral loopback port. Its native VS Code API bridge is simulated, while the actual extension-host logic calls the real CLI/providers. PostgreSQL screenshots execute migrations, recovery and generation only in a new disposable database. Other provider screenshots reconnect to the integration scripts' live disposable fixtures; Pinecone uses an explicit local HTTP API-contract example; Milvus uses the authenticated live container described below. Native authentication, installation, file-picker and confirmation dialogs are not fabricated or captured. No user database, saved design or connection profile is used.

Thirty-nine PNGs and `guides/images/workflows/manifest.json` record the capture basis and source/image hashes. The runner checks that fixture credentials do not appear in visible content. Visually inspect the captures for readability before committing them. `docs:check` validates local guide/README links, heading anchors, PNG dimensions, screenshot coverage and source/image provenance. Changes to captured implementation files require regeneration. Test-only changes and prose changes do not.

The workflow guide source and screenshots are bundled with the VSIX. **Rust ORM: Open User Guide** opens `guides/index.md` in the built-in Markdown preview. Publication and hosted-account acceptance are separate from local capture generation.

## Live Milvus and hosted qualification

`npm run test:milvus` starts an isolated Milvus 3.0.8 container pinned by digest, with embedded etcd/local storage and authentication. It binds only an ephemeral loopback REST port, owns its container and removes it and its data afterward. Allow 4 GiB container memory and two CPUs. No user server or database is used. Standard designer CI runs this check.

The check covers real inspection, invalid-token rejection, durable design serialization, nonempty bounded record previews, exact Int64 IDs, hidden embeddings, actual metadata-based models/CRUD compilation and a generated create/get/upsert/list/delete lifecycle. Its representative schema uses a manual Int64 key, a three-dimensional FloatVector, nullable VarChar and dynamic fields with strong consistency. It does not qualify every Milvus codec, cluster mode or hosted Zilliz deployment.

Hosted Pinecone/Zilliz checks are prepared but require dedicated, quiet, already-seeded test resources and read credentials. They make no schema or record writes. They verify HTTPS/authentication rejection, catalog/document round trips, a nonempty record preview, stable record-schema metadata and compile the actual generated model/CRUD modules. They do not execute generated hosted writes, validate billing, or create an index/cluster. Collection display/load status may change independently of its record schema.

From the repository root, use Node 24.5+ and Cargo:

```sh
cargo build --locked
install -m 600 .env.qualification.example .env.qualification
# Edit .env.qualification locally; never paste tokens into chat or commit them.
node --env-file=.env.qualification vscode/test/hosted-qualification.js pinecone
node --env-file=.env.qualification vscode/test/hosted-qualification.js zilliz
```

For Pinecone, URL is the project control-plane origin, OBJECT the existing index and NAMESPACE the seeded namespace; SCHEMA is the saved design label. For Zilliz, URL is the cluster HTTPS origin, SCHEMA the database name and OBJECT the seeded collection. Use a CRUD-supported record schema. No request or record dumps are retained. Sampling can transfer sensitive values, so use synthetic data. Missing credentials or an empty sample fails, rather than reporting skipped checks as successful qualification.

The manual **Hosted vector qualification** GitHub workflow accepts either provider. Configure the corresponding TOKEN secret and URL/SCHEMA/OBJECT variables (plus optional PINECONE_NAMESPACE) in the `vector-qualification` environment. Use environment protection if hosted runs need approval. No hosted acceptance is claimed until that workflow or the local command actually passes against the intended service.
