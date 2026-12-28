use rust_orm_gen::context::{DbContext, GenerateOptions};
use rust_orm_gen::db::PostgresConnectionManager;
use std::path::PathBuf;

const HELP: &str = "rust_orm_gen — PostgreSQL to plain Rust models and CRUD functions

USAGE:
  rust_orm_gen generate [OPTIONS]
  rust_orm_gen inspect [CONNECTION OPTIONS]  Print schema JSON for the visual designer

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
}
fn parse_generate(args: &[String]) -> Result<GenerateArgs, String> {
    let mut parsed = GenerateArgs {
        url: None,
        output: "src/db".into(),
        root_cert: None,
        options: GenerateOptions::default(),
    };
    let mut args = args.iter();
    while let Some(flag) = args.next() {
        match flag.as_str() {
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
        "generate" | "inspect" => {
            let parsed = parse_generate(&args[1..])?;
            let url = parsed
                .url
                .or_else(|| std::env::var("DATABASE_URL").ok())
                .ok_or("provide --database-url or set DATABASE_URL")?;
            let mut context = DbContext::new(&url).await?;
            if let Some(path) = parsed.root_cert {
                context.manager = context.manager.with_root_certificate(path);
            }
            if args[0] == "inspect" {
                if parsed.options.force
                    || parsed.options.check
                    || !parsed.options.tables.is_empty()
                    || parsed.output != std::path::Path::new("src/db")
                {
                    return Err("inspect accepts only connection and --schema options".into());
                }
                let mut client = context.manager.connect().await?;
                println!(
                    "{}",
                    serde_json::to_string(
                        &rust_orm_gen::designer::inspect(&mut client, &parsed.options.schema)
                            .await?
                    )?
                );
                return Ok(());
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
