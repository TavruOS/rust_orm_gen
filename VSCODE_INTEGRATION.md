# VS Code

Open the repository in VS Code and use Rust Analyzer for navigation and Cargo diagnostics. The checked-in workspace is optional; no project-specific extension is required.

Use the commands in [Development](DEVELOPMENT_SETUP.md). Code generation is `cargo run -- generate --output src/db`; `--check` verifies existing output. Visualization is `cargo run --example visualization_example`; there is no `visualize` CLI subcommand.

See [Readme.md](Readme.md) for current APIs and limitations.
