# Schema visualization

`SchemaVisualizer::new(tables, relationships)` accepts explicit metadata. Use `with_theme` or `with_config` to adjust presentation.

Supported methods:

- `generate_html()` produces an HTML table view with search, zoom, theme switching, HTML download, and browser print.
- `generate_json_schema()` serializes project metadata as JSON; it is not a JSON Schema validation specification.
- `generate_dot()`, `generate_mermaid()`, and `generate_plantuml()` produce diagram text.

`export_svg()`, `export_pdf()`, and `export_visio()` return unsupported errors. Render DOT externally or print HTML to PDF. HTML shows tables and constraints, without relationship edges.

```sh
cargo run --example visualization_example
dot -Tsvg examples/output/schema.dot -o /tmp/schema.svg
```

The example requires no database and writes five formats to `examples/output/`. Diagram text restricts unsupported identifiers. HTML escapes schema names and rejects unsafe CSS values.

`SchemaMonitor` emits simulated heartbeats and stores up to 100 events. It does not connect to PostgreSQL or detect changes. The interval must exceed zero. Do not use it as an operational monitor.

See [Readme.md](Readme.md) for discovery and generation.
