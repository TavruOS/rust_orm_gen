#!/usr/bin/env python3
"""Exercise the exact registry artifact in isolation, without publishing credentials."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import time
import tomllib

from release import ROOT, published


def run(args, **kwargs):
    return subprocess.run(args, check=True, timeout=900, **kwargs)


def verify(version, commit, work):
    # Newly uploaded versions can take a short time to reach registry readers.
    for attempt in range(6):
        if published(version, commit):
            break
        if attempt == 5:
            raise RuntimeError("published version did not become available")
        time.sleep(10)
    work.mkdir(parents=True, exist_ok=False)
    env = os.environ.copy()
    for key in ("DATABASE_URL", "CARGO_REGISTRY_TOKEN", "CARGO_REGISTRIES_CRATES_IO_TOKEN"):
        env.pop(key, None)
    env.update(CARGO_HOME=str(work / "cargo-home"), CARGO_TARGET_DIR=str(work / "target"))
    run(["cargo", "install", "rust_orm_gen", "--version", f"={version}", "--locked",
         "--registry", "crates-io", "--root", str(work / "install")], cwd=work, env=env)
    binary = str(work / "install/bin/rust_orm_gen")
    app = work / "app"
    (app / "src").mkdir(parents=True)

    def cli(args, expected, message):
        result = subprocess.run([binary, *args], cwd=app, env=env, text=True,
                                capture_output=True, timeout=30)
        if result.returncode != expected or message not in result.stdout + result.stderr:
            raise RuntimeError(f"CLI check {args[0]} failed: {result.stdout}\n{result.stderr}")
        print(f"PASS: CLI {args[0]}", flush=True)

    cli(["--version"], 0, f"rust_orm_gen {version}\n")
    cli(["--help"], 0, "--ssl-root-cert")
    cli(["generate", "--help"], 0, "USAGE:")
    cli(["generate"], 1, "provide --database-url or set DATABASE_URL")
    cli(["generate", "--force", "--check"], 1, "--force and --check cannot be combined")
    cli(["generate", "--output"], 1, "--output requires a value")
    cli(["unknown-command"], 1, "unknown command")
    container = run(["docker", "run", "-d", "--rm", "-e", "POSTGRES_USER=orm_fixture",
                     "-e", "POSTGRES_PASSWORD=orm_fixture_only", "-e", "POSTGRES_DB=orm_fixture",
                     "-p", "127.0.0.1::5432", "postgres:17-bookworm"],
                    capture_output=True, text=True).stdout.strip()
    try:
        for attempt in range(30):
            ready = subprocess.run(["docker", "exec", container, "pg_isready", "-h", "127.0.0.1", "-U",
                                    "orm_fixture", "-d", "orm_fixture"], capture_output=True)
            if ready.returncode == 0:
                break
            if attempt == 29:
                raise RuntimeError("PostgreSQL did not become ready")
            time.sleep(1)
        ca = work / "tls/ca.crt"
        run(["bash", str(ROOT / "scripts/configure-tls-fixture.sh"), container, str(ca.parent)])
        run(["docker", "exec", "-u", "postgres", container, "sh", "-c",
             'data_dir=$(psql -U orm_fixture -d orm_fixture -Atc "SHOW data_directory"); '
             'sed -i "1i hostnossl all all all reject" "$data_dir/pg_hba.conf"; '
             'psql -U orm_fixture -d orm_fixture -v ON_ERROR_STOP=1 -c "SELECT pg_reload_conf()"'])
        source = next((work / "cargo-home/registry/src").glob(f"*/rust_orm_gen-{version}"))
        run(["docker", "exec", "-i", container, "psql", "-v", "ON_ERROR_STOP=1", "-U",
             "orm_fixture", "-d", "orm_fixture"], input=(source / "examples/schema.sql").read_bytes())
        port = run(["docker", "port", container, "5432/tcp"], capture_output=True,
                   text=True).stdout.strip().rsplit(":", 1)[1]
        url = f"postgres://orm_fixture:orm_fixture_only@localhost:{port}/orm_fixture?sslmode=require"

        def generate(connection, output, trusted=True, expected=0, message="Generated output"):
            args = ["generate", "--schema", "codegen_demo", "--database-url", connection,
                    "--output", str(output)]
            if trusted:
                args += ["--ssl-root-cert", str(ca)]
            cli(args, expected, message)
            if expected and output.exists():
                raise RuntimeError("failed TLS connection wrote generated files")

        generate(url, app / "src/db")
        check = ["generate", "--schema", "codegen_demo", "--database-url", url,
                 "--ssl-root-cert", str(ca), "--output", str(app / "src/db")]
        cli(check + ["--check"], 0, "up to date")
        model = app / "src/db/customers.rs"
        original = model.read_bytes()
        edited = original + b"\n// local application edit\n"
        model.write_bytes(edited)
        for flags in (["--check"], []):
            result = subprocess.run([binary, *check, *flags], cwd=app, env=env,
                                    capture_output=True, timeout=30)
            if result.returncode == 0 or model.read_bytes() != edited:
                raise RuntimeError("regeneration did not protect local edits")
        cli(check + ["--force"], 0, "Generated output")
        if model.read_bytes() != original:
            raise RuntimeError("forced regeneration did not restore generated code")
        cli(check + ["--check"], 0, "up to date")
        generate(url.split("?")[0], work / "default-tls")
        generate(url, work / "untrusted", False, 1, "TLS handshake")
        generate(url.replace("localhost", "127.0.0.1"), work / "wrong-host", True, 1, "TLS handshake")
        generate(url.replace("sslmode=require", "sslmode=disable"), work / "plaintext", True, 1, "ConnectionError")
        manifest = (source / "examples/demo-app/Cargo.toml.example").read_text()
        if "rust_orm_gen" in tomllib.loads(manifest).get("dependencies", {}):
            raise RuntimeError("standalone demo must not depend on rust_orm_gen")
        (app / "Cargo.toml").write_text(manifest + '\nnative-tls = "0.2"\npostgres-native-tls = "0.5"\n')
        shutil.copy(source / "Cargo.lock", app / "Cargo.lock")
        main = (source / "examples/demo-app/src/main.rs").read_text()
        old = 'tokio_postgres::connect(&std::env::var("DATABASE_URL")?, tokio_postgres::NoTls)'
        if main.count(old) != 1:
            raise RuntimeError("demo connection changed; update the TLS smoke test")
        main = main.replace(old, '''tokio_postgres::connect(&std::env::var("DATABASE_URL")?, {
            let ca = native_tls::Certificate::from_pem(&std::fs::read(std::env::var("TEST_CA")?)?)?;
            let mut builder = native_tls::TlsConnector::builder();
            builder.add_root_certificate(ca);
            postgres_native_tls::MakeTlsConnector::new(builder.build()?)
        })''')
        anchor = "let task = tokio::spawn(connection);"
        if main.count(anchor) != 1:
            raise RuntimeError("demo task changed; update the TLS smoke test")
        main = main.replace(anchor, anchor + '''
    let ssl = client.query_one("SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()", &[]).await?;
    assert!(ssl.get::<_, bool>(0));
    println!("Verified active TLS session");''')
        (app / "src/main.rs").write_text(main)
        env.update(DATABASE_URL=url, TEST_CA=str(ca), CARGO_TARGET_DIR=str(work / "generated-target"))
        run(["cargo", "run", "--offline", "--manifest-path", str(app / "Cargo.toml")], cwd=app, env=env)
        print("PASS: registry CLI, verified TLS, and standalone generated application", flush=True)
    finally:
        run(["docker", "rm", "-f", container])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", required=True)
    parser.add_argument("--commit", required=True)
    parser.add_argument("--work-dir", type=Path, required=True)
    args = parser.parse_args()
    verify(args.version, args.commit, args.work_dir.resolve())
