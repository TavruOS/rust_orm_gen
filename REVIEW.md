> Historical review of 0.3.1. The [0.4 changes](CHANGELOG.md) and [current usage](Readme.md) supersede its feature limitations and compatibility notes.

# ORM, PostgreSQL, and Rust review

Three specialist reviews were integrated and validated. Findings and resulting behavior:

| Severity | Finding | Fix and evidence |
| --- | --- | --- |
| High | CRUD used nonexistent builder APIs, temporary borrows, incorrect UPDATE placeholders, and missing RETURNING. | Parameterized SQL, quoted identifiers, separate key binding, RETURNING, and fallible decoding. A standalone generated client compiles and performs live CRUD. |
| High | Keyed methods assumed any id column was a key. | Verify a sole-column id primary key. Direct generators without key evidence emit create/list only. |
| High | Nullability, codec types, and tables with the same name across schemas produced incorrect models. | Public base-table scope, ordered metadata, nullable Option fields, chrono/UUID/JSON codecs, and explicit errors for unsupported writes/types. Live nullable, JSONB, UUID, date, and quoted-name coverage. |
| High | Schema names and comments could escape paths, Rust syntax, or HTML. | Normalize identifiers, reject collisions, escape serde strings/comments, quote SQL, escape HTML, validate CSS, and restrict diagram identifiers. Generated-client and injection regressions. |
| High | New migration versions failed lookup; SQL and version recording were not atomic. | query_opt, multi-statement execution, transaction and advisory lock. Live application, repeat-skip, and failed-batch rollback tests. |
| High | migrate dropped its connection driver, preventing progress. | Spawn the driver and return argument errors. |
| Medium | Unexported transaction helper had unusable callback lifetimes. | Export and separate borrow lifetimes; live commit/rollback tests. |
| Medium | NOT NULL domains were reported nullable in FK discovery. | Include domain nullability; live catalog fixture. |
| Medium | Generation swallowed errors and overwrote output before detecting later invalid tables. | Propagate errors and prepare all outputs before writing; sentinel preservation regression. |
| Medium | Aggregate-only queries retained SELECT *. | Replace implicit wildcard; regression assertion. |
| Medium | SVG/PDF/Visio exports returned fabricated files. | Explicit unsupported errors; remove fake fixtures and update example. HTML download has correct format. |
| Medium | Monitoring claimed database checks, accepted zero intervals, and could revive stopped tasks after restart. | Label simulated heartbeats, reject zero, cancel stopped tasks, remove fake HTML freshness, and test restart. |
| Medium | Ordinary tests required an undeclared live database. | Explicit live-test markers, disposable fixtures, and PostgreSQL 16/17/18 CI. |
| Low | Dead CLI and duplicate model trait referenced unused/nonexistent APIs. | Remove unexported dead files; retain query_builder::Model. |

## Compatibility

run_migrations requires &mut Client. generate_structs returns OrmError. Nullable metadata strings have a trailing ? and generate Option fields. Unusual identifiers may receive different normalized Rust names. Keyed CRUD is omitted without confirmed key evidence. Unsupported codecs, generated/identity-always writes, invalid diagram inputs, and unimplemented exporters return errors.

## Validation

Local Linux, Rust 1.99, disposable PostgreSQL 16.16:

- cargo fmt --all -- --check
- cargo clippy --locked --all-targets -- -D warnings
- cargo test --locked --all-targets
- With DATABASE_URL and TEST_DATABASE_URL set to the disposable server: cargo test --locked --all-targets -- --ignored --test-threads=1
- Generated downstream client compiled offline and performed live create/get/update/list/delete and NULL/value round trips.
- Visualization example ran and regenerated supported sample outputs.
- Static site structure, local assets, and fragment links checked before publication.

Hosted CI separately runs Rust and database checks against PostgreSQL 16, 17, and 18. Consult the workflow run for hosted results.

## Remaining limits

Bundled connections use NoTls; verified TLS requires a caller-configured client. Generation targets public base tables, supplies all insert fields including defaults/serial values, and rejects unsupported types and generated/identity-always columns. Complex keys do not receive keyed CRUD. Files are overwritten; filesystem failures can leave partial output after schema validation.

Raw query clauses and migration SQL are trusted developer inputs. Migration SQL must remain in the runner's transaction. Automatic down migrations and migration-file loading are absent; the binary migrate list is empty. Monitoring is simulated. Direct SVG/PDF/Visio export is absent. Diagram text requires simple identifiers; HTML/JSON retain arbitrary names.

No full dependency vulnerability audit, verified-TLS integration, Windows/macOS runtime tests, or external diagram renderer tests were performed. No browser was available for visual inspection; the site was checked structurally and over HTTP.
