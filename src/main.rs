use rust_orm_gen::context::{DbContext, GenerateOptions};
use rust_orm_gen::db::PostgresConnectionManager;
use std::path::PathBuf;

const HELP: &str =
    "rust_orm_gen — Rust models and CRUD from database metadata; live PostgreSQL tools

USAGE:
  rust_orm_gen generate [OPTIONS]
  rust_orm_gen sample --schema NAME --table NAME [CONNECTION OPTIONS]
  rust_orm_gen query --request FILE [CONNECTION OPTIONS]
  rust_orm_gen models --request FILE [--crud] [--preview | --output DIR [--check | --force]]
  rust_orm_gen inspect [CONNECTION OPTIONS] [--allow-missing]  Print schema JSON
  rust_orm_gen plan --request FILE [CONNECTION OPTIONS]
  rust_orm_gen apply --plan FILE --expected-checksum SHA256 [CONNECTION OPTIONS]
  rust_orm_gen history --project-id ID --schema NAME [CONNECTION OPTIONS]
  rust_orm_gen history --plan FILE --expected-checksum SHA256 [CONNECTION OPTIONS]

OPTIONS:
  --database-url URL    PostgreSQL connection string (default: DATABASE_URL)
  --output DIR          Generated module directory (default: src/db)
  --schema NAME         PostgreSQL schema (default: public)
  --table NAME          Generate only this table; repeat for multiple tables
  --ssl-root-cert FILE  Additional trusted PEM CA certificate
  --check               Exit nonzero if generated output differs; write nothing
  --force               Replace changed output and remove stale managed files
  -h, --help            Show this help
  -V, --version         Print version

TLS verifies certificates and hostnames by default. For trusted local plaintext,
set sslmode=disable explicitly in the connection string.
Generated files belong in a dedicated directory; keep application edits outside.

Legacy commands: generate-schema URL (print structs), migrate URL (empty list).
";

struct GenerateArgs {
    url: Option<String>,
    output: PathBuf,
    root_cert: Option<PathBuf>,
    options: GenerateOptions,
    allow_missing: bool,
}
fn parse_generate(args: &[String]) -> Result<GenerateArgs, String> {
    let mut parsed = GenerateArgs {
        url: None,
        output: "src/db".into(),
        root_cert: None,
        options: GenerateOptions::default(),
        allow_missing: false,
    };
    let mut args = args.iter();
    while let Some(flag) = args.next() {
        match flag.as_str() {
            "--allow-missing" => parsed.allow_missing = true,
            "--force" => parsed.options.force = true,
            "--check" => parsed.options.check = true,
            "--database-url" | "--output" | "--schema" | "--table" | "--ssl-root-cert" => {
                let value = args
                    .next()
                    .filter(|s| !s.starts_with("--") && !s.is_empty())
                    .ok_or_else(|| format!("{flag} requires a value"))?;
                match flag.as_str() {
                    "--database-url" => parsed.url = Some(value.clone()),
                    "--output" => parsed.output = value.into(),
                    "--schema" => parsed.options.schema = value.clone(),
                    "--table" => parsed.options.tables.push(value.clone()),
                    _ => parsed.root_cert = Some(value.into()),
                }
            }
            _ => return Err("unknown option; use --help".into()),
        }
    }
    if parsed.options.force && parsed.options.check {
        return Err("--force and --check cannot be combined".into());
    }
    Ok(parsed)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    dotenv::dotenv().ok();
    env_logger::init();
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.is_empty() || args.iter().any(|a| a == "--help" || a == "-h") {
        print!("{HELP}");
        return Ok(());
    }
    if args.as_slice() == ["--version"] || args.as_slice() == ["-V"] {
        println!("rust_orm_gen {}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }
    match args[0].as_str() {
        "models" => {
            use std::io::Read;
            let mut file = None;
            let mut output = None;
            let mut preview = false;
            let mut crud = false;
            let mut force = false;
            let mut check = false;
            let mut flags = std::collections::BTreeSet::new();
            let mut iter = args[1..].iter();
            while let Some(flag) = iter.next() {
                if !flags.insert(flag.as_str()) {
                    return Err("duplicate models option".into());
                }
                match flag.as_str() {
                    "--request" | "--output" => {
                        let value = iter
                            .next()
                            .filter(|value| !value.starts_with("--") && !value.is_empty())
                            .ok_or("models option requires a value")?;
                        if flag == "--request" {
                            file = Some(value)
                        } else {
                            output = Some(value)
                        }
                    }
                    "--preview" => preview = true,
                    "--crud" => crud = true,
                    "--check" => check = true,
                    "--force" => force = true,
                    _ => return Err("unknown models option".into()),
                }
            }
            if (preview && (output.is_some() || force || check))
                || (!preview && output.is_none())
                || (force && check)
            {
                return Err(
                    "use --preview or --output DIR with optional --check or --force".into(),
                );
            }
            let mut bytes = Vec::new();
            std::fs::File::open(file.ok_or("models requires --request FILE")?)?
                .take(5 * 1024 * 1024 + 1)
                .read_to_end(&mut bytes)?;
            if bytes.len() > 5 * 1024 * 1024 {
                return Err("Models request exceeds 5 MiB".into());
            }
            let mut request: rust_orm_gen::models::Request = serde_json::from_slice(&bytes)?;
            request.crud |= crud;
            if preview {
                let files = rust_orm_gen::models::compile(&request)?;
                println!("{}", serde_json::to_string(&files)?);
            } else {
                let changed = rust_orm_gen::models::generate(
                    &request,
                    std::path::Path::new(output.unwrap()),
                    force,
                    check,
                )?;
                if check {
                    println!("Generated models are up to date.");
                } else {
                    println!("Generated models ({} files changed).", changed.len());
                }
            }
        }

        "plan" | "apply" | "history" | "query" => {
            let mut flags = std::collections::BTreeMap::new();
            let mut iter = args[1..].iter();
            while let Some(flag) = iter.next() {
                if ![
                    "--request",
                    "--plan",
                    "--expected-checksum",
                    "--project-id",
                    "--schema",
                    "--database-url",
                    "--ssl-root-cert",
                ]
                .contains(&flag.as_str())
                {
                    return Err("unknown migration option".into());
                }
                let value = iter
                    .next()
                    .filter(|v| !v.starts_with("--") && !v.is_empty())
                    .ok_or("migration option requires a value")?;
                if flags.insert(flag.as_str(), value.as_str()).is_some() {
                    return Err("duplicate migration option".into());
                }
            }
            let allowed = match args[0].as_str() {
                "plan" | "query" => vec!["--request"],
                "apply" => vec!["--plan", "--expected-checksum"],
                _ if flags.contains_key("--plan") || flags.contains_key("--expected-checksum") => {
                    vec!["--plan", "--expected-checksum"]
                }
                _ => vec!["--project-id", "--schema"],
            };
            if flags
                .keys()
                .any(|k| !allowed.contains(k) && !["--database-url", "--ssl-root-cert"].contains(k))
            {
                return Err("option does not belong to this migration command".into());
            }
            let required = |name| {
                flags
                    .get(name)
                    .copied()
                    .ok_or("missing required migration option")
            };
            let url = flags
                .get("--database-url")
                .map(|s| s.to_string())
                .or_else(|| std::env::var("DATABASE_URL").ok())
                .ok_or("provide --database-url or set DATABASE_URL")?;
            let mut manager = PostgresConnectionManager::new(url);
            if let Some(cert) = flags.get("--ssl-root-cert") {
                manager = manager.with_root_certificate(cert);
            }
            let mut client = manager.connect().await?;
            let read = |file: &str| -> Result<Vec<u8>, Box<dyn std::error::Error>> {
                use std::io::Read;
                let mut bytes = Vec::new();
                std::fs::File::open(file)?
                    .take(5 * 1024 * 1024 + 1)
                    .read_to_end(&mut bytes)?;
                if bytes.len() > 5 * 1024 * 1024 {
                    return Err("Migration document exceeds 5 MiB".into());
                }
                Ok(bytes)
            };
            let result = match args[0].as_str() {
                "query" => {
                    rust_orm_gen::designer::query(
                        &mut client,
                        serde_json::from_slice(&read(required("--request")?)?)?,
                    )
                    .await?
                }
                "plan" => serde_json::to_value(
                    rust_orm_gen::design_migrations::plan(
                        &mut client,
                        serde_json::from_slice(&read(required("--request")?)?)?,
                    )
                    .await?,
                )?,
                "apply" => serde_json::to_value(
                    rust_orm_gen::design_migrations::apply(
                        &mut client,
                        &serde_json::from_slice(&read(required("--plan")?)?)?,
                        required("--expected-checksum")?,
                    )
                    .await?,
                )?,
                _ if flags.contains_key("--plan") || flags.contains_key("--expected-checksum") => {
                    serde_json::to_value(
                        rust_orm_gen::design_migrations::history_for_plan(
                            &mut client,
                            &serde_json::from_slice(&read(required("--plan")?)?)?,
                            required("--expected-checksum")?,
                        )
                        .await?,
                    )?
                }
                _ => serde_json::to_value(
                    rust_orm_gen::design_migrations::history(
                        &mut client,
                        required("--project-id")?,
                        required("--schema")?,
                    )
                    .await?,
                )?,
            };
            println!("{}", serde_json::to_string(&result)?);
        }
        "generate" | "inspect" | "sample" => {
            let parsed = parse_generate(&args[1..])?;
            let url = parsed
                .url
                .or_else(|| std::env::var("DATABASE_URL").ok())
                .ok_or("provide --database-url or set DATABASE_URL")?;
            let mut context = DbContext::new(&url).await?;
            if let Some(path) = parsed.root_cert {
                context.manager = context.manager.with_root_certificate(path);
            }
            if args[0] == "sample" {
                if parsed.options.tables.len() != 1
                    || parsed.options.force
                    || parsed.options.check
                    || parsed.allow_missing
                    || parsed.output != std::path::Path::new("src/db")
                {
                    return Err("sample requires exactly one --table and accepts connection options and --schema only".into());
                }
                let mut client = context.manager.connect().await?;
                let rows = rust_orm_gen::designer::sample(
                    &mut client,
                    &parsed.options.schema,
                    &parsed.options.tables[0],
                )
                .await?;
                println!("{}", serde_json::to_string(&rows)?);
                return Ok(());
            } else if args[0] == "inspect" {
                if parsed.options.force
                    || parsed.options.check
                    || !parsed.options.tables.is_empty()
                    || parsed.output != std::path::Path::new("src/db")
                {
                    return Err("inspect accepts only connection and --schema options".into());
                }
                let mut client = context.manager.connect().await?;
                let snapshot = if parsed.allow_missing {
                    rust_orm_gen::designer::inspect_optional(&mut client, &parsed.options.schema)
                        .await?
                } else {
                    Some(
                        rust_orm_gen::designer::inspect(&mut client, &parsed.options.schema)
                            .await?,
                    )
                };
                println!("{}", serde_json::to_string(&snapshot)?);
                return Ok(());
            }
            if parsed.allow_missing {
                return Err("--allow-missing is only supported by inspect".into());
            }
            let changed = context.generate(&parsed.output, &parsed.options).await?;
            if parsed.options.check {
                println!("Generated output is up to date.");
            } else {
                println!(
                    "Generated output: {} ({} files changed)",
                    parsed.output.display(),
                    changed.len()
                );
            }
        }
        "generate-schema" | "migrate" if args.len() == 2 => {
            if args[0] == "generate-schema" {
                rust_orm_gen::generator::generate_structs(&args[1]).await?;
            } else {
                let mut client = PostgresConnectionManager::new(args[1].clone())
                    .connect()
                    .await?;
                rust_orm_gen::migrations::run_migrations(&mut client, &[]).await?;
                println!("Migration bookkeeping initialized; define application migrations through the library API.");
            }
        }
        _ => return Err("unknown command or missing arguments; use --help".into()),
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parses_selection_and_rejects_ambiguous_modes() {
        let args = [
            "--schema", "app", "--table", "accounts", "--table", "orders", "--check",
        ]
        .map(String::from);
        let parsed = parse_generate(&args).unwrap();
        assert_eq!(parsed.options.schema, "app");
        assert_eq!(parsed.options.tables, ["accounts", "orders"]);
        assert!(parsed.options.check);
        for invalid in [
            vec!["--check", "--force"],
            vec!["--output"],
            vec!["--unknown"],
        ] {
            assert!(
                parse_generate(&invalid.into_iter().map(String::from).collect::<Vec<_>>()).is_err()
            );
        }
    }
}
