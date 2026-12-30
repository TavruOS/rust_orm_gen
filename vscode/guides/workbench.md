# Organize, query, compare and document a schema

[Guide index](index.md) · [Schema navigation](schema-navigation.md) · [Migration review](postgres-workflow.md)

These are development additions after 0.5.0. Use the matching development VSIX; the published 0.5.0 package does not include them.

## Save multiple diagrams

All diagrams share one schema definition and generation selection. Their membership and positions are independent.

1. Search table/column names, or focus a relationship neighborhood.
2. Click **Save visible as diagram**, enter a name and save the design.
3. Use **Diagram** to switch between saved views and **All objects**. Rename or remove a named diagram with its toolbar buttons. Removing a diagram retains its database objects and can be undone.
4. The explorer still lists all matching objects. In a named diagram, use its **+ / −** buttons to add/remove membership. Generation checkboxes remain separate.
5. Drag cards or use **Auto layout** within the diagram, then save. Native Undo/Redo, closing and reopening retain diagrams and positions.

![Named diagram with a subset of a live PostgreSQL schema](images/workflows/multiple-diagrams.png)

The document supports up to 30 diagrams, including All objects, within the existing 200-object/10,000-column bounds. Older documents acquire an All objects view without changing their imported schema. Diagram membership can retain a missing object's name after refresh; only objects present in the current schema are drawn. Exports include all saved diagram groups.

## Build a read-only query

Available for PostgreSQL, DuckDB, MariaDB and SQLite. Vector providers retain their existing record preview; they do not expose SQL.

1. Connect and open **Query**.
2. Select an imported table and 1–20 columns. Ctrl/Cmd-click selects multiple columns.
3. Optionally choose a filter column and text comparison, or **Is NULL / Is not NULL**. Text comparisons use the database's text representation and collation; they are not numeric range comparisons.
4. Optionally select an ordering column and direction. Set a limit of 1–100 rows.
5. Click **Run SELECT**. Inspect the executed SQL and parameters alongside the result grid.
6. Use **Export results CSV** to save these application records explicitly. CSV quotes cells and prefixes formula-like values with an apostrophe for spreadsheet safety; SQL NULL exports as an empty cell.

![An actual filtered and sorted PostgreSQL SELECT](images/workflows/query-builder.png)

Filters and results remain transient and are never saved with `.orm.json`. A document edit invalidates displayed results and CSV export. Each cell is capped at 1,000 characters and successful query responses at 1 MiB; reduce the row/column count if the response is too large. PostgreSQL and MariaDB use read-only transactions with five-second statement limits; DuckDB/SQLite use their read-only client modes and a 30-second process limit. Your database account's SELECT/read permissions still apply.

This first query tool handles one table, projection, one text/null filter and ordering. It does not accept arbitrary SQL, perform joins, edit records, run scripts or expose query plans. The PostgreSQL CLI also accepts a structured JSON request with `query --request FILE`; do not store sensitive filter values in committed requests.

## Compare schema definitions

1. Open **Compare**. The current design, including drafts, is the **expected source**.
2. Choose **Compare with live database** to inspect its current catalog without refreshing/rebasing your document, or **Compare with saved design** and select another `.orm.json` for the same provider.
3. Filter the report by table, column or difference. Expand an entry for expected/actual definitions.
4. **Missing in target** means the current design expects something the target lacks. **Extra in target** means the target contains something absent from the current design. **Changed in target** compares definitions.
5. Use **Export last comparison** for a Markdown report of that comparison snapshot.

![Draft desired schema compared with a fresh live PostgreSQL catalog](images/workflows/schema-comparison.png)

Comparison includes tables, column types/nullability/defaults/identity/generated properties, declared keys and relationships. Vector comparisons use declared record schemas rather than transient load/status properties. Local schema names are normalized when comparing keys/relationships across different schema labels. External schema references are retained. Known changes to key referenceability are reported; missing legacy eligibility metadata is treated as unknown. Declared primary and foreign keys are compared with equivalent imported constraints; unnamed declarations use a matching live constraint name when available. Names are compared literally: a rename appears as missing/extra objects, not a guessed rename.

A schema edit invalidates the on-screen comparison. Comparison itself changes neither database nor design, and does not clear or generate a migration plan. There is no automatic synchronization or destructive DDL here; use the existing reviewed additive PostgreSQL migration workflow for supported additions. Grants, functions, triggers, index definitions outside the imported catalog and every vendor-specific attribute are outside this comparison's scope.

## Export offline documentation

Choose **Export HTML** or **Export Markdown**, then select a separate destination file. Exports include the schema/provider, named diagram memberships, tables, columns, defaults, keys, relationships, draft references and declared vector record schemas. Draft additions are marked.

![Offline HTML documentation exported by the extension](images/workflows/schema-documentation.png)

HTML is self-contained and script-free, with compact SVG diagrams and full definitions below them. Its diagrams use a compact documentation layout rather than the saved canvas coordinates. Open it in a browser to read offline or use the browser's Print/Save as PDF. Markdown provides memberships and definitions in a portable text document; it does not embed graphical diagrams.

Schema documentation excludes connection profiles, tokens, migration recovery pointers, output directories, query filters and result rows. It intentionally includes database metadata such as defaults, so review metadata for sensitive literals before sharing. Export does not publish or upload the file. CSV is a separate data export and can contain sensitive application records.
