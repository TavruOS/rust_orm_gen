# Quick reference

Print structs from a local database:

```sh
cargo run -- generate-schema "$DATABASE_URL"
```

Generate files through `context::DbContext::reverse_engineer(output_dir, author, github_link)`. Discovery uses `discovery::discover(&mut client, &schemas)`. Migrations use `migrations::run_migrations(&mut client, &migrations)`.

Generated CRUD writes to `public`. Only verified single-column `id` primary keys get keyed methods. Nullable columns become `Option<T>`; unsupported types fail explicitly. Bundled connection helpers use `NoTls`.

See [Readme.md](Readme.md) for current APIs; [development](DEVELOPMENT_SETUP.md) for tests; [visualization](VISUALIZATION_GUIDE.md) for diagrams.
