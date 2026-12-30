/* The VS Code API and connection details never enter the document model. */
(() => {
  "use strict";
  const api = acquireVsCodeApi();
  const M = globalThis.OrmModel;
  const $ = (id) => document.getElementById(id);
  let doc = api.getState()?.doc || M.example();
  let diagrams = api.getState()?.diagrams || [
    { id: "all", name: "All objects", tables: [], positions: {} },
  ];
  let activeDiagram = api.getState()?.activeDiagram || "all";
  let comparison = null;
  let comparisonSignature = "";
  let selected = doc.tables[0]?.name;
  let checked = new Set(doc.tables.filter((t) => !t.draft).map((t) => t.name));
  let live = false;
  let zoom = 1;
  let busy = true;
  let restoreFocus = null;
  let version = 0;
  let pending = null;
  let editingColumn = null;
  let received = false;
  let targetLabel = "Offline design";
  let catalogAt = null;
  let reviewedPlan = null;
  let reviewedSignature = "";
  const signature = (design) =>
    JSON.stringify({
      schema: design.schema,
      catalog: design.catalog,
      tables: design.tables.map(({ position, ...table }) => table),
    });
  let sampleKey = "",
    sampleRequest = 0;
  let codeFiles = [];
  let activeView = "design";
  let capabilities = {
    label: "PostgreSQL",
    kind: "relational",
    editable: true,
  };
  const svgNS = "http://www.w3.org/2000/svg";
  function text(tag, value, cls) {
    const el = document.createElement(tag);
    el.textContent = value;
    if (cls) el.className = cls;
    return el;
  }
  function status(message, error = false) {
    $("status").textContent = message;
    $("status").className = error ? "error" : "";
    $("status").setAttribute("role", error ? "alert" : "status");
  }
  function setBusy(value) {
    if (value && !busy) {
      const active = document.activeElement;
      restoreFocus = active?.dataset.focusKey || active?.id || null;
    }
    busy = value;
    $("controls").disabled = value;
    if (!value) {
      $("operation").hidden = true;
      const target =
        document.getElementById(restoreFocus) ||
        [...document.querySelectorAll("[data-focus-key]")].find(
          (el) => el.dataset.focusKey === restoreFocus,
        );
      if (target && !target.disabled && !target.closest("[hidden]"))
        target.focus({ preventScroll: true });
      restoreFocus = null;
    }
    $("controls").setAttribute("aria-busy", String(value));
    $("controls").title = value
      ? "Wait for the current operation to finish."
      : "";
  }
  function remember() {
    api.setState({ doc, diagrams, activeDiagram });
  }
  function change(action) {
    if (busy) return;
    const backup = structuredClone({ doc, diagrams, activeDiagram });
    try {
      action();
      M.validate(doc);
      remember();
      render();
      send("edit", { doc, selection: [...checked], version });
      return true;
    } catch (error) {
      ({ doc, diagrams, activeDiagram } = backup);
      remember();
      render();
      status(error.message, true);
      return false;
    }
  }
  function send(type, extra = {}) {
    if (busy) return;
    setBusy(true);
    status("Working… wait before editing or saving.");
    if (type === "edit") {
      storeDiagram();
      extra = { ...extra, diagrams, activeDiagram };
    }
    api.postMessage({ type, ...extra });
  }
  async function ask(label, value = "", confirmOnly = false) {
    if (busy) return null;
    const dialog = $("prompt-dialog");
    $("prompt-label").textContent = label;
    $("prompt-value").value = value;
    $("prompt-value").hidden = confirmOnly;
    dialog.returnValue = "cancel";
    dialog.showModal();
    if (!confirmOnly) $("prompt-value").focus();
    return new Promise((resolve) =>
      dialog.addEventListener(
        "close",
        () =>
          resolve(
            dialog.returnValue === "ok"
              ? confirmOnly
                ? true
                : $("prompt-value").value
              : null,
          ),
        { once: true },
      ),
    );
  }
  function key(table, col) {
    const primary =
      col.primaryKey ||
      doc.catalog.keys.some(
        (k) =>
          k.schema === doc.schema &&
          k.table === table.name &&
          k.primary &&
          k.columns.includes(col.name),
      );
    const foreign =
      col.reference ||
      doc.catalog.relationships.some(
        (f) =>
          f.from_schema === doc.schema &&
          f.from_table === table.name &&
          f.columns.some((c) => c.from === col.name),
      );
    return primary ? "PK" : foreign ? "FK" : "";
  }
  function position(table, index, tables = doc.tables) {
    if (
      !table.position ||
      !Number.isFinite(table.position.x) ||
      !Number.isFinite(table.position.y)
    ) {
      let y = 45;
      for (let row = 0; row < Math.floor(index / 2); row++)
        y +=
          Math.max(
            ...tables
              .slice(row * 2, row * 2 + 2)
              .map((t) => 44 + Math.max(1, t.columns.length) * 34),
          ) + 85;
      table.position = { x: 45 + (index % 2) * 330, y };
    }
    return table.position;
  }
  function matches(table) {
    const query = $("filter").value.trim().toLowerCase();
    return (
      !query ||
      table.name.toLowerCase().includes(query) ||
      table.columns.some((column) => column.name.toLowerCase().includes(query))
    );
  }
  function visibleTables() {
    const diagram = diagrams.find((item) => item.id === activeDiagram);
    const members = doc.tables.filter(
      (table) => activeDiagram === "all" || diagram.tables.includes(table.name),
    );
    if ($("diagram-scope").value !== "related") return members.filter(matches);
    const names = new Set([selected]);
    for (const relation of doc.catalog.relationships) {
      if (
        relation.from_schema === doc.schema &&
        relation.from_table === selected &&
        relation.to_schema === doc.schema
      )
        names.add(relation.to_table);
      if (
        relation.to_schema === doc.schema &&
        relation.to_table === selected &&
        relation.from_schema === doc.schema
      )
        names.add(relation.from_table);
    }
    for (const table of doc.tables)
      for (const column of table.columns)
        if (column.reference) {
          if (table.name === selected) names.add(column.reference.table);
          if (column.reference.table === selected) names.add(table.name);
        }
    return members.filter((table) => names.has(table.name));
  }
  function relations() {
    const svg = $("relations");
    svg.replaceChildren();
    const visible = new Map(
      visibleTables().map((table) => [table.name, table]),
    );
    const edges = doc.catalog.relationships
      .filter((f) => f.from_schema === doc.schema && f.to_schema === doc.schema)
      .map((f) => ({
        from: f.from_table,
        to: f.to_table,
        label: f.columns.map((c) => c.from + " → " + c.to).join(", "),
        kind: f.cardinality === "one-to-one" ? "1 → 1" : "N → 1",
      }));
    for (const table of doc.tables)
      for (const col of table.columns)
        if (col.reference)
          edges.push({
            from: table.name,
            to: col.reference.table,
            label: col.name + " → " + col.reference.column,
            kind:
              table.columns.filter((c) => c.primaryKey).length === 1 &&
              col.primaryKey
                ? "1 → 1"
                : "N → 1",
          });
    for (const edge of edges) {
      const from = visible.get(edge.from),
        to = visible.get(edge.to);
      if (!from || !to) continue;
      const a = from.position,
        b = to.position;
      const right = a.x <= b.x;
      const x1 = a.x + (right ? 245 : 0),
        y1 = a.y + 30,
        x2 = b.x + (right ? 0 : 245),
        y2 = b.y + 30;
      const bend = right ? 65 : -65;
      const curve = document.createElementNS(svgNS, "path");
      curve.setAttribute(
        "d",
        `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`,
      );
      curve.setAttribute(
        "class",
        "relation" +
          (edge.from === selected || edge.to === selected ? " selected" : ""),
      );
      const title = document.createElementNS(svgNS, "title");
      title.textContent = edge.label;
      curve.append(title);
      svg.append(curve);
      const label = document.createElementNS(svgNS, "text");
      label.textContent = edge.kind;
      label.setAttribute("x", (x1 + x2) / 2);
      label.setAttribute("y", (y1 + y2) / 2 - 9);
      label.setAttribute("text-anchor", "middle");
      label.setAttribute("class", "relation-label");
      svg.append(label);
    }
  }
  function choose(name) {
    if (busy) return;
    selected = name;
    if (
      $("diagram-scope").value === "matches" &&
      !matches(doc.tables.find((table) => table.name === name))
    )
      $("filter").value = "";
    sampleKey = "";
    editingColumn = null;
    render();
    showView("design");
    const card = [...$("cards").children].find(
      (card) => card.dataset.table === name,
    );
    card?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  function requestRows(force = false) {
    const table = doc.tables.find((table) => table.name === selected);
    const key = JSON.stringify([
      version,
      selected,
      live,
      $("data-namespace").value,
    ]);
    if (!force && key === sampleKey) return;
    sampleKey = key;
    sampleRequest++;
    $("data-grid").querySelector("thead").replaceChildren();
    $("data-grid").querySelector("tbody").replaceChildren();
    $("data-title").textContent = selected
      ? selected + " · up to 10 rows"
      : "Data preview · up to 10 rows";
    $("data-refresh").disabled = !live || !table || !!table.draft;
    $("data-namespace-label").hidden = doc.dialect !== "pinecone";
    if (!live || !table || table.draft) {
      $("data-note").textContent = table?.draft
        ? "Draft table: apply its migration before inspecting data."
        : "Connect and select a live table to inspect data.";
      return;
    }
    $("data-note").textContent = "Loading up to 10 rows…";
    // Samples are ephemeral: never pass them to setState or the design document.
    api.postMessage({
      type: "sample",
      table: selected,
      version,
      requestId: sampleRequest,
      namespace: $("data-namespace").value,
    });
  }
  $("data-refresh").addEventListener("click", () => requestRows(true));
  $("data-namespace").addEventListener("change", () => requestRows(true));
  function storeDiagram() {
    const current = diagrams.find((diagram) => diagram.id === activeDiagram);
    current.positions = Object.fromEntries(
      doc.tables
        .filter(
          (table) =>
            activeDiagram === "all" || current.tables.includes(table.name),
        )
        .filter((table) => table.position)
        .map((table) => [table.name, structuredClone(table.position)]),
    );
  }
  function loadDiagram(id) {
    activeDiagram = id;
    const positions = diagrams.find((diagram) => diagram.id === id).positions;
    const all = diagrams[0].positions;
    for (const table of doc.tables) {
      const point = Object.hasOwn(positions, table.name)
        ? positions[table.name]
        : Object.hasOwn(all, table.name)
          ? all[table.name]
          : null;
      if (point) table.position = structuredClone(point);
    }
  }
  function renderQueryForm() {
    const chosen = $("query-table").value || selected;
    $("query-table").replaceChildren(
      ...doc.tables
        .filter((table) => !table.draft)
        .map((table) => new Option(table.name, table.name)),
    );
    if (doc.tables.some((table) => !table.draft && table.name === chosen))
      $("query-table").value = chosen;
    const table = doc.tables.find(
      (table) => table.name === $("query-table").value,
    );
    const fields =
      table?.columns
        .filter((column) => !column.draft)
        .map((column) => column.name) || [];
    const old =
      $("query-columns").dataset.table === table?.name
        ? new Set(
            [...$("query-columns").selectedOptions].map(
              (option) => option.value,
            ),
          )
        : new Set(fields.slice(0, 20));
    $("query-columns").replaceChildren(
      ...fields.map((name) => new Option(name, name, false, old.has(name))),
    );
    $("query-columns").dataset.table = table?.name || "";
    for (const id of ["query-filter-column", "query-order"]) {
      const value = $(id).value;
      $(id).replaceChildren(
        new Option(id === "query-order" ? "Unspecified" : "No filter", ""),
        ...fields.map((name) => new Option(name, name)),
      );
      if (fields.includes(value)) $(id).value = value;
    }
  }
  function renderComparison() {
    if (comparison && comparisonSignature !== signature(doc)) comparison = null;
    $("compare-export").disabled = !comparison;
    $("compare-results").replaceChildren();
    if (!comparison) {
      $("compare-note").textContent =
        "No current comparison. Run again after schema changes.";
      return;
    }
    const query = $("compare-filter").value.toLowerCase();
    const differences = comparison.differences.filter((item) =>
      JSON.stringify(item).toLowerCase().includes(query),
    );
    $("compare-note").textContent =
      `Expected: current ${comparison.source} design → Actual: ${comparison.label}. ${differences.length} of ${comparison.differences.length} differences. No changes applied.`;
    for (const item of differences) {
      const row = text("details", "", "operation-row");
      row.append(
        text(
          "summary",
          `${item.status} · ${item.kind} · ${item.table} ${item.name}`,
        ),
        text(
          "pre",
          "Expected:\n" +
            JSON.stringify(item.expected, null, 2) +
            "\nActual:\n" +
            JSON.stringify(item.actual, null, 2),
        ),
      );
      $("compare-results").append(row);
    }
  }
  $("diagram").addEventListener("change", () =>
    change(() => {
      storeDiagram();
      loadDiagram($("diagram").value);
    }),
  );
  $("diagram-add").addEventListener("click", async () => {
    const name = await ask("Name this diagram (current visible objects)");
    if (!name?.trim()) return;
    change(() => {
      if (diagrams.length >= 30) throw Error("At most 30 diagrams per design.");
      storeDiagram();
      const tables = visibleTables().map((table) => table.name);
      if (!tables.length)
        throw Error("Show at least one object before saving a diagram.");
      const id =
        "diagram_" + Date.now() + "_" + Math.random().toString(16).slice(2);
      diagrams.push({ id, name: name.trim(), tables, positions: {} });
      activeDiagram = id;
    });
  });
  $("diagram-rename").addEventListener("click", async () => {
    const diagram = diagrams.find((item) => item.id === activeDiagram);
    const name = await ask("Rename diagram", diagram.name);
    if (name?.trim() && activeDiagram !== "all")
      change(() => {
        diagram.name = name.trim();
      });
  });
  $("diagram-remove").addEventListener("click", async () => {
    if (
      activeDiagram === "all" ||
      !(await ask(
        "Remove this diagram? Tables and database objects are retained; Undo restores the diagram.",
        "",
        true,
      ))
    )
      return;
    change(() => {
      diagrams = diagrams.filter((diagram) => diagram.id !== activeDiagram);
      loadDiagram("all");
    });
  });
  $("export-html").addEventListener("click", () =>
    send("export", { format: "html" }),
  );
  $("export-md").addEventListener("click", () =>
    send("export", { format: "md" }),
  );
  $("view-query").addEventListener("click", () => showView("query"));
  $("view-compare").addEventListener("click", () => showView("compare"));
  $("compare-live").addEventListener("click", () =>
    send("compare", { source: "live" }),
  );
  $("compare-file").addEventListener("click", () =>
    send("compare", { source: "file" }),
  );
  $("compare-filter").addEventListener("input", renderComparison);
  $("compare-export").addEventListener("click", () => send("exportComparison"));
  $("query-table").addEventListener("change", renderQueryForm);
  $("query-run").addEventListener("click", () => {
    $("query-csv").disabled = true;
    $("query-grid").querySelector("thead").replaceChildren();
    $("query-grid").querySelector("tbody").replaceChildren();
    $("query-sql").textContent = "";
    $("query-note").textContent = "Running bounded read-only SELECT…";
    send("query", {
      request: {
        schema: doc.schema,
        table: $("query-table").value,
        columns: [...$("query-columns").selectedOptions].map(
          (option) => option.value,
        ),
        limit: Number($("query-limit").value),
        orderBy: $("query-order").value || null,
        descending: $("query-direction").value === "desc",
        filter: $("query-filter-column").value
          ? {
              column: $("query-filter-column").value,
              operator: $("query-operator").value,
              value: $("query-value").value,
            }
          : null,
      },
    });
  });
  $("query-csv").addEventListener("click", () => send("queryCsv"));
  function render() {
    const focused = document.activeElement?.dataset.focusKey;
    const chosenDiagram = activeDiagram;
    $("diagram").replaceChildren(
      ...diagrams.map((diagram) => new Option(diagram.name, diagram.id)),
    );
    $("diagram").value = chosenDiagram;
    $("diagram-rename").disabled = $("diagram-remove").disabled =
      activeDiagram === "all";
    $("view-query").disabled = capabilities.kind !== "relational";
    $("query-run").disabled =
      !live ||
      capabilities.kind !== "relational" ||
      !doc.tables.some((table) => !table.draft);
    $("compare-live").disabled = !live;
    renderQueryForm();
    renderComparison();
    requestRows();
    capabilities.generation ||= capabilities.editable ? "crud" : "models";
    const objectNoun = capabilities.objectNoun || "collection";
    $("crud-option").hidden = doc.dialect === "postgres" || !doc.dialect;
    $("code-help").textContent =
      capabilities.generation === "models"
        ? "Preview models and optional CRUD from refreshed metadata. Schemaless fields remain JSON; unsupported codecs stop CRUD generation."
        : "Preview exact Rust output from selected live tables. Draft additions are excluded until applied.";
    $("designer-title").textContent =
      capabilities.label +
      (capabilities.kind === "collections"
        ? " " + objectNoun + " explorer"
        : capabilities.editable
          ? " schema designer"
          : " schema explorer");
    $("explorer-kind").textContent =
      capabilities.kind === "collections"
        ? objectNoun === "index"
          ? "INDEXES"
          : "COLLECTIONS"
        : "EXPLORER";
    $("provider-capabilities").hidden = capabilities.editable;
    $("provider-capabilities").textContent =
      capabilities.kind === "collections"
        ? "Read-only explorer with models and optional provider CRUD generation. Select a collection to inspect up to 10 records below. Embeddings are hidden. SQL migrations are unavailable."
        : "Read-only explorer with models and optional keyed CRUD generation. Select a table to inspect up to 10 rows below. Schema editing and migrations remain PostgreSQL-only.";
    if (capabilities.note)
      $("provider-capabilities").textContent += " " + capabilities.note;
    $("workflow-tagline").textContent = capabilities.editable
      ? "PostgreSQL → plain Rust"
      : capabilities.label + " · metadata explorer";
    $("inspector-hint").textContent = capabilities.editable
      ? "Imported columns are read-only. Existing tables accept nullable additions without defaults. Review and apply saved migrations here, then generate Rust from the refreshed catalog."
      : "Read-only metadata exploration. Arrange and save the diagram, or Refresh to inspect the current definitions. Select objects to preview and generate typed Rust models. Database changes are unavailable for this provider.";
    $("add-table").disabled = !capabilities.editable;
    $("view-code").disabled = !capabilities.generation;
    $("view-changes").disabled = !capabilities.editable;
    $("inspector-kind").textContent =
      capabilities.kind === "collections"
        ? objectNoun === "index"
          ? "INDEX DETAILS"
          : "COLLECTION DETAILS"
        : "TABLE DETAILS";
    $("explorer-hint").textContent = capabilities.editable
      ? "Select tables for code generation. Select a card to inspect its columns."
      : "Select objects for typed models. Select a card to inspect metadata; database contents are read-only.";
    $("schema-name").textContent = doc.schema;
    $("table-count").textContent = doc.tables.length;
    $("summary").textContent =
      `${doc.tables.length} ${capabilities.kind === "collections" ? (objectNoun === "index" ? "indexes" : "collections") : "tables"} · ${doc.tables.reduce((n, t) => n + t.columns.length, 0)} ${capabilities.kind === "collections" ? "properties" : "columns"}` +
      (capabilities.editable
        ? ` · ${doc.tables.filter((t) => t.draft).length} new tables`
        : " · read-only");
    $("source").textContent = targetLabel;
    $("connection-label").textContent = live
      ? "Connected · read-only"
      : "Design locally";
    $("generate").disabled =
      !capabilities.generation ||
      !live ||
      checked.size === 0 ||
      (pending && pending.status !== "planned");
    $("preview-code").disabled = $("generate").disabled;
    $("view-history").disabled = !live || !capabilities.editable;
    $("open-code").disabled = !codeFiles.length;
    $("refresh").disabled = !live;
    $("sql").disabled =
      !capabilities.editable ||
      !live ||
      (pending && pending.status !== "planned");
    $("apply").disabled = !capabilities.editable || !live || !pending;
    const newTables = doc.tables.filter((t) => t.draft).length;
    const newColumns = doc.tables
      .filter((t) => !t.draft)
      .reduce((sum, t) => sum + t.columns.filter((c) => c.draft).length, 0);
    $("workflow").textContent =
      (live ? "Connected" : "Offline") +
      " · " +
      newTables +
      " new tables · " +
      newColumns +
      " added columns · " +
      checked.size +
      " tables selected" +
      (catalogAt
        ? " · Catalog refreshed " + new Date(catalogAt).toLocaleTimeString()
        : "");
    $("migration-state").textContent = pending
      ? pending.status !== "planned"
        ? "Previous Apply needs reconciliation; Refresh to verify history."
        : "Saved migration: " + pending.id + ". Review SQL before applying."
      : "Review changes to create a saved migration.";
    if (!capabilities.editable)
      $("workflow").textContent =
        (live ? "Connected" : "Offline") +
        " · " +
        capabilities.label +
        " · read-only metadata" +
        (catalogAt
          ? " · Catalog refreshed " + new Date(catalogAt).toLocaleTimeString()
          : "");
    $("tables").replaceChildren();
    $("cards").replaceChildren();
    const visible = visibleTables();
    const shown = new Set(visible.map((table) => table.name));
    $("navigation-count").textContent =
      `${doc.tables.filter(matches).length} matches · ${visible.length} on diagram · ${checked.size} selected for generation`;
    $("select-matches").disabled = !capabilities.generation;
    $("clear-selection").disabled = !capabilities.generation;
    doc.tables.forEach((table, index) => {
      position(table, index);
      if (matches(table)) {
        const row = text(
          "div",
          "",
          "table-entry" + (selected === table.name ? " active" : ""),
        );
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.checked = checked.has(table.name);
        checkbox.disabled = !!table.draft || !capabilities.generation;
        checkbox.setAttribute("aria-label", "Generate " + table.name);
        checkbox.addEventListener("change", () => {
          checkbox.checked
            ? checked.add(table.name)
            : checked.delete(table.name);
          remember();
          send("edit", { doc, selection: [...checked], version });
        });
        const button = text("button", table.name);
        button.dataset.focusKey = "explorer:" + table.name;
        button.setAttribute("aria-pressed", String(selected === table.name));
        button.addEventListener("click", () => choose(table.name));
        row.append(checkbox, button, text("small", table.columns.length));
        if (activeDiagram !== "all") {
          const diagram = diagrams.find((item) => item.id === activeDiagram);
          const member = diagram.tables.includes(table.name);
          const toggle = text("button", member ? "−" : "+");
          toggle.setAttribute(
            "aria-label",
            `${member ? "Remove" : "Add"} ${table.name} ${member ? "from" : "to"} diagram`,
          );
          toggle.addEventListener("click", () =>
            change(() => {
              diagram.tables = member
                ? diagram.tables.filter((name) => name !== table.name)
                : [...diagram.tables, table.name];
            }),
          );
          row.append(toggle);
        }
        $("tables").append(row);
      }
      if (!shown.has(table.name)) return;
      const card = text(
        "article",
        "",
        "table-card" + (selected === table.name ? " selected" : ""),
      );
      card.dataset.table = table.name;
      const point = position(table, index);
      card.style.left = point.x + "px";
      card.style.top = point.y + "px";
      const title = text("button", "", "card-title");
      title.append(
        text("span", table.name),
        text(
          "small",
          capabilities.kind === "collections"
            ? objectNoun.toUpperCase()
            : table.draft
              ? "NEW"
              : "TABLE",
          "tag",
        ),
      );
      title.setAttribute("aria-label", "Select or drag " + table.name);
      title.dataset.focusKey = "card:" + table.name;
      title.setAttribute("aria-describedby", "diagram-help");
      title.setAttribute("aria-pressed", String(selected === table.name));
      title.addEventListener("keydown", (event) => {
        if (busy) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          choose(table.name);
        }
        const step = {
          ArrowLeft: [-20, 0],
          ArrowRight: [20, 0],
          ArrowUp: [0, -20],
          ArrowDown: [0, 20],
        }[event.key];
        if (step) {
          event.preventDefault();
          point.x = Math.max(0, Math.min(1000000, point.x + step[0]));
          point.y = Math.max(0, Math.min(1000000, point.y + step[1]));
          card.style.left = point.x + "px";
          card.style.top = point.y + "px";
          relations();
          remember();
          send("edit", { doc, selection: [...checked], version });
        }
      });
      title.addEventListener("pointerdown", (event) => {
        if (busy || event.button !== 0) return;
        selected = table.name;
        const start = { x: event.clientX, y: event.clientY };
        const initialX = point.x,
          initialY = point.y;
        title.setPointerCapture(event.pointerId);
        const move = (e) => {
          if (busy) return;
          point.x = Math.max(
            0,
            Math.min(1000000, initialX + (e.clientX - start.x) / zoom),
          );
          point.y = Math.max(
            0,
            Math.min(1000000, initialY + (e.clientY - start.y) / zoom),
          );
          card.style.left = point.x + "px";
          card.style.top = point.y + "px";
          relations();
        };
        const up = () => {
          title.removeEventListener("pointermove", move);
          title.removeEventListener("pointerup", up);
          title.removeEventListener("pointercancel", up);
          remember();
          render();
          send("edit", { doc, selection: [...checked], version });
        };
        title.addEventListener("pointermove", move);
        title.addEventListener("pointerup", up);
        title.addEventListener("pointercancel", up);
      });
      card.append(title);
      for (const col of table.columns) {
        const row = text(
          "div",
          "",
          "card-column" + (col.draft ? " draft" : ""),
        );
        row.append(
          text("span", key(table, col), "key"),
          text("span", col.name, "name"),
          text("span", col.dataType + (col.nullable ? " ?" : ""), "type"),
        );
        card.append(row);
      }
      if (!table.columns.length)
        card.append(
          text(
            "div",
            capabilities.editable
              ? "Add your first column →"
              : "No visible metadata properties.",
            "empty-card",
          ),
        );
      $("cards").append(card);
    });
    $("surface").style.width =
      Math.max(2000, ...visible.map((t) => t.position.x + 350)) + "px";
    $("surface").style.height =
      Math.max(
        1600,
        ...visible.map((t) => t.position.y + 150 + t.columns.length * 34),
      ) + "px";
    relations();
    inspector();
    renderChanges();
    if (focused && !busy)
      [...document.querySelectorAll("[data-focus-key]")]
        .find((el) => el.dataset.focusKey === focused)
        ?.focus({ preventScroll: true });
  }
  function renderChanges() {
    if (reviewedPlan && reviewedSignature !== signature(doc))
      reviewedPlan = null;
    $("changes-list").replaceChildren();
    $("migration-summary").replaceChildren();
    $("operation-count").textContent = "";
    $("operation-filter").hidden = !reviewedPlan;
    if (reviewedPlan) {
      const plan = reviewedPlan;
      const target = plan.target || {};
      for (const [label, value] of [
        ["Description", plan.description],
        ["Database", target.database],
        [
          "Server",
          `${target.serverAddress || "local socket"}:${target.serverPort || "local"}`,
        ],
        ["Schema", plan.schema],
        ["Migration", plan.id],
        ["Checksum", plan.checksum],
        [
          "Recovery",
          pending && pending.id === plan.id
            ? pending.status
            : "Preview only · save the migration before Apply",
        ],
      ]) {
        if (value == null) continue;
        $("migration-summary").append(
          text("dt", label),
          text("dd", String(value)),
        );
      }
      const query = $("operation-filter").value.trim().toLowerCase();
      const operations = plan.operations.filter((operation) =>
        JSON.stringify(operation).toLowerCase().includes(query),
      );
      $("operation-count").textContent =
        `${operations.length} of ${plan.operations.length} operations · ${new Set(plan.operations.map((operation) => operation.table).filter(Boolean)).size} affected tables · transactional, additive only · no down migration`;
      for (const operation of operations) {
        const row = text(
          "div",
          operation.kind +
            " · " +
            (operation.table || doc.schema) +
            (operation.column ? "." + operation.column : ""),
          "operation-row",
        );
        if (operation.table) {
          const before = plan.baseline?.tables.find(
            (table) => table.name === operation.table,
          );
          const after = plan.tables?.find(
            (table) => table.name === operation.table,
          );
          if (operation.column) {
            const describe = (column) =>
              column
                ? `${column.dataType} · ${column.nullable ? "nullable" : "required"}`
                : "absent";
            row.append(
              text(
                "p",
                "Before: " +
                  describe(
                    before?.columns.find(
                      (column) => column.name === operation.column,
                    ),
                  ) +
                  " → After: " +
                  describe(
                    after?.columns.find(
                      (column) => column.name === operation.column,
                    ),
                  ),
                "hint",
              ),
            );
          } else if (after)
            row.append(
              text(
                "p",
                `Before: ${before ? "existing table" : "absent"} → After: ${after.columns.length} columns`,
                "hint",
              ),
            );
          row.append(
            text(
              "p",
              before
                ? "Locks: existing table may block concurrent work; foreign-key validation can scan records."
                : "Locks: new objects and referenced tables may acquire locks.",
              "hint",
            ),
          );
        }
        row.append(text("code", operation.sql));
        $("changes-list").append(row);
      }
      return;
    }
    for (const table of doc.tables) {
      if (table.draft)
        $("changes-list").append(
          text(
            "div",
            "Create table " +
              table.name +
              " · " +
              table.columns.length +
              " columns",
            "operation-row",
          ),
        );
      else
        for (const column of table.columns.filter((c) => c.draft))
          $("changes-list").append(
            text(
              "div",
              "Add column " +
                table.name +
                "." +
                column.name +
                " · " +
                column.dataType +
                (column.nullable ? " · nullable" : " · required"),
              "operation-row",
            ),
          );
    }
    if (!$("changes-list").children.length)
      $("changes-list").textContent =
        "No draft additions. Your imported schema is unchanged.";
  }
  function renderRelationships(table) {
    const box = $("relationships");
    box.replaceChildren();
    box.hidden = capabilities.kind === "collections";
    if (!table || capabilities.kind === "collections") return;
    box.append(text("h3", "Keys & relationships"));
    for (const key of doc.catalog.keys.filter(
      (k) => k.schema === doc.schema && k.table === table.name,
    ))
      box.append(
        text(
          "p",
          (key.primary ? "Primary key" : "Unique key") +
            " · " +
            key.name +
            " (" +
            key.columns.join(", ") +
            ")" +
            (key.referenceable === false ? " · unavailable as FK target" : ""),
          "hint",
        ),
      );
    const relations = doc.catalog.relationships.filter(
      (f) =>
        (f.from_schema === doc.schema && f.from_table === table.name) ||
        (f.to_schema === doc.schema && f.to_table === table.name),
    );
    for (const from of doc.tables)
      for (const column of from.columns)
        if (
          column.reference &&
          (from.name === table.name || column.reference.table === table.name)
        )
          relations.push({
            name: "Draft relationship",
            from_schema: doc.schema,
            from_table: from.name,
            to_schema: doc.schema,
            to_table: column.reference.table,
            columns: [{ from: column.name, to: column.reference.column }],
            draft: true,
          });
    for (const relation of relations) {
      const details = document.createElement("details");
      details.append(text("summary", relation.name));
      details.append(
        text(
          "p",
          relation.from_schema +
            "." +
            relation.from_table +
            " → " +
            relation.to_schema +
            "." +
            relation.to_table,
          "hint",
        ),
      );
      details.append(
        text(
          "p",
          relation.columns
            .map((pair) => pair.from + " → " + pair.to)
            .join(", "),
          "hint",
        ),
      );
      details.append(
        text(
          "p",
          relation.draft
            ? "Draft · apply before generating"
            : "Update " +
                relation.on_update +
                " · Delete " +
                relation.on_delete +
                (relation.deferrable
                  ? " · deferrable"
                  : relation.deferrable === false
                    ? " · immediate"
                    : " · timing unavailable") +
                (relation.validated === false ? " · not validated" : ""),
          "hint",
        ),
      );
      const other =
        relation.from_schema === doc.schema &&
        relation.from_table === table.name
          ? { schema: relation.to_schema, name: relation.to_table }
          : { schema: relation.from_schema, name: relation.from_table };
      if (
        other.schema === doc.schema &&
        doc.tables.some((t) => t.name === other.name)
      ) {
        const button = text("button", "Go to " + other.name);
        button.addEventListener("click", () => choose(other.name));
        details.append(button);
      }
      box.append(details);
    }
    if (!box.querySelector("details") && box.children.length === 1)
      box.append(
        text("p", "No imported keys or relationships for this table.", "hint"),
      );
  }
  function inspector() {
    const table = doc.tables.find((t) => t.name === selected);
    renderRelationships(table);
    $("cancel-column").hidden = !editingColumn;
    $("selected-name").textContent = table?.name || "Select a table";
    $("selected-info").textContent = !capabilities.editable
      ? capabilities.kind === "collections"
        ? "Declared collection metadata. The read-only sample below shows records; embedding columns are hidden."
        : "Imported catalog · read-only exploration."
      : table
        ? table.draft
          ? "New table · edit this draft before reviewing a migration."
          : "Existing table · add columns without changing the live database."
        : "Select a card or add a table.";
    $("column-list").replaceChildren();
    $("column-form").hidden = !table || !capabilities.editable;
    $("remove-table").hidden = !table?.draft;
    $("rename-table").hidden = !table?.draft;
    $("column-form-title").textContent = editingColumn
      ? "Edit draft column"
      : "Add a column";
    $("column-form").querySelector('button[type="submit"]').textContent =
      editingColumn ? "Save column" : "Add column";
    $("identity").disabled = !table?.draft;
    $("column-default").disabled = !table?.draft;
    $("nullable").disabled = !table?.draft;
    if (!table?.draft) {
      $("nullable").checked = true;
      $("identity").checked = false;
      $("column-default").value = "";
    }
    $("primary-key").disabled = !table?.draft;
    if (!table?.draft) $("primary-key").checked = false;
    for (const col of table?.columns || []) {
      const row = text("div", "", "field-row");
      const info = text("div", "");
      info.append(
        text("strong", col.name),
        text(
          "small",
          capabilities.kind === "collections"
            ? col.dataType
            : col.dataType +
                " · " +
                (col.nullable ? "nullable" : "required") +
                (!capabilities.editable
                  ? ""
                  : col.generated
                    ? " · computed; omitted from inserts"
                    : col.identity
                      ? " · identity; omitted from inserts"
                      : col.default
                        ? " · defaulted; omitted from inserts"
                        : " · included in inserts") +
                (key(table, col) ? " · " + key(table, col) : ""),
        ),
      );
      row.append(info);
      if (table.draft || col.draft) {
        const edit = text("button", "Edit");
        edit.setAttribute("aria-label", "Edit column " + col.name);
        edit.addEventListener("click", () => {
          if (busy) return;
          editingColumn = { table: table.name, name: col.name };
          $("column-name").value = col.name;
          if (
            ![...$("column-type").options].some(
              (option) => option.value === col.dataType,
            )
          )
            $("column-type").add(new Option(col.dataType, col.dataType));
          $("column-type").value = col.dataType;
          $("nullable").checked = !!col.nullable;
          $("primary-key").checked = !!col.primaryKey;
          $("identity").checked = !!col.identity;
          $("column-default").value = col.default || "";
          $("reference").value = col.reference
            ? JSON.stringify(col.reference)
            : "";
          inspector();
          $("column-name").focus();
        });
        row.append(edit);
        const remove = text("button", "×");
        remove.setAttribute("aria-label", "Remove column " + col.name);
        remove.addEventListener("click", () => {
          if (table.columns.length === 1 && table.draft) {
            status("Remove the table to discard its final column.", true);
            return;
          }
          change(() => {
            table.columns = table.columns.filter((c) => c !== col);
          });
        });
        row.append(remove);
      }
      $("column-list").append(row);
    }
    const ref = $("reference"),
      old = ref.value;
    ref.replaceChildren(new Option("No relationship", ""));
    for (const target of doc.tables)
      for (const col of target.columns) {
        const unique = M.canReference(doc, target, col);
        if (unique)
          ref.add(
            new Option(
              target.name + "." + col.name,
              JSON.stringify({ table: target.name, column: col.name }),
            ),
          );
      }
    if ([...ref.options].some((o) => o.value === old)) ref.value = old;
  }
  for (const type of M.types) $("column-type").add(new Option(type, type));
  $("column-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const table = doc.tables.find((t) => t.name === selected);
    if (!table) return;
    const saved = change(() => {
      const col = {
        name: $("column-name").value,
        dataType: $("column-type").value,
        nullable: $("nullable").checked,
        primaryKey: $("primary-key").checked,
        identity: $("identity").checked,
        default: $("column-default").value || null,
        draft: true,
      };
      if ($("reference").value)
        col.reference = JSON.parse($("reference").value);
      if (editingColumn && editingColumn.table === table.name) {
        const index = table.columns.findIndex(
          (c) => c.name === editingColumn.name,
        );
        if (index < 0) throw Error("Draft column is no longer available.");
        const previous = table.columns[index].name;
        table.columns[index] = col;
        for (const target of doc.tables)
          for (const field of target.columns)
            if (
              field.reference?.table === table.name &&
              field.reference.column === previous
            )
              field.reference.column = col.name;
      } else table.columns.push(col);
    });
    if (saved) {
      editingColumn = null;
      $("column-form").reset();
      inspector();
    }
  });
  $("cancel-column").addEventListener("click", () => {
    editingColumn = null;
    $("column-form").reset();
    inspector();
  });
  $("primary-key").addEventListener("change", () => {
    if ($("primary-key").checked) $("nullable").checked = false;
  });
  $("identity").addEventListener("change", () => {
    if ($("identity").checked) {
      $("nullable").checked = false;
      $("column-default").value = "";
    }
  });
  $("add-table").addEventListener("click", async () => {
    const name = await ask("New PostgreSQL table name");
    if (!name) return;
    change(() => {
      doc.tables.push({
        name,
        draft: true,
        columns: [
          {
            name: "id",
            dataType: "bigint",
            nullable: false,
            primaryKey: true,
            identity: true,
            draft: true,
          },
        ],
      });
      if (activeDiagram !== "all")
        diagrams
          .find((diagram) => diagram.id === activeDiagram)
          .tables.push(name);
      selected = name;
    });
  });
  $("remove-table").addEventListener("click", () =>
    change(() => {
      for (const diagram of diagrams) {
        diagram.tables = diagram.tables.filter((name) => name !== selected);
        diagram.positions = Object.fromEntries(
          Object.entries(diagram.positions).filter(
            ([name]) => name !== selected,
          ),
        );
      }
      doc.tables = doc.tables.filter((t) => t.name !== selected);
      selected = doc.tables[0]?.name;
    }),
  );
  $("rename-table").addEventListener("click", async () => {
    const table = doc.tables.find((t) => t.name === selected);
    if (!table?.draft) return;
    const name = await ask("Rename draft table", table.name);
    if (!name) return;
    change(() => {
      const previous = table.name;
      table.name = name;
      for (const diagram of diagrams) {
        diagram.tables = diagram.tables.map((member) =>
          member === previous ? name : member,
        );
        diagram.positions = Object.fromEntries(
          Object.entries(diagram.positions).map(([member, point]) => [
            member === previous ? name : member,
            point,
          ]),
        );
      }
      for (const target of doc.tables)
        for (const field of target.columns)
          if (field.reference?.table === previous) field.reference.table = name;
      selected = name;
    });
  });
  for (const action of [
    "new",
    "example",
    "open",
    "save",
    "connect",
    "refresh",
    "apply",
    "undo",
    "redo",
  ])
    $(action).addEventListener("click", () => send(action));
  $("sql").addEventListener("click", () => send("review"));
  $("generate").addEventListener("click", () =>
    send("generate", { crud: $("include-crud").checked }),
  );
  function showView(name) {
    $("viewport").hidden = name !== "design";
    $("data-panel").hidden = name !== "design";
    $("changes-view").hidden = name !== "changes";
    $("history-view").hidden = name !== "history";
    $("code-view").hidden = name !== "code";
    $("query-view").hidden = name !== "query";
    $("compare-view").hidden = name !== "compare";
    activeView = name;
    for (const view of [
      "design",
      "changes",
      "history",
      "code",
      "query",
      "compare",
    ]) {
      $("view-" + view).setAttribute("aria-pressed", String(view === name));
      $("view-" + view).setAttribute(
        "aria-controls",
        view === "design" ? "viewport" : view + "-view",
      );
    }
  }
  $("data-cancel").addEventListener("click", () =>
    api.postMessage({ type: "cancel-sample" }),
  );
  $("operation-cancel").addEventListener("click", () => {
    api.postMessage({ type: "cancel" });
    $("operation-cancel").disabled = true;
    $("operation-label").textContent =
      "Cancelling… waiting for the operation to stop.";
  });
  $("generate-code").addEventListener("click", () =>
    send("generate", { crud: $("include-crud").checked }),
  );
  $("setup-code").addEventListener("click", () => send("setup-code"));
  $("check-project").addEventListener("click", () => send("check-project"));
  $("view-code").addEventListener("click", () => showView("code"));
  $("include-crud").addEventListener("change", () => {
    codeFiles = [];
    $("code-file").replaceChildren();
    $("code-file").disabled = true;
    $("open-code").disabled = true;
    $("code-output").textContent =
      "Generation mode changed. Preview again for current output.";
  });
  $("preview-code").addEventListener("click", () => {
    codeFiles = [];
    $("code-file").replaceChildren();
    $("code-file").disabled = true;
    $("open-code").disabled = true;
    $("code-output").textContent =
      "Preparing exact CLI output. Errors appear in the status bar below.";
    send("preview", { crud: $("include-crud").checked });
  });
  $("code-file").addEventListener("change", () => {
    $("code-output").textContent =
      codeFiles.find((file) => file.name === $("code-file").value)?.contents ||
      "";
  });
  $("open-code").addEventListener("click", () =>
    send("open-code", { name: $("code-file").value, version }),
  );
  $("view-design").addEventListener("click", () => showView("design"));
  $("view-changes").addEventListener("click", () => showView("changes"));
  $("view-history").addEventListener("click", () => {
    showView("history");
    send("history");
  });
  window.addEventListener("keydown", (event) => {
    if (
      (event.ctrlKey || event.metaKey) &&
      event.key.toLowerCase() === "z" &&
      !["INPUT", "TEXTAREA"].includes(event.target.tagName)
    ) {
      event.preventDefault();
      send(event.shiftKey ? "redo" : "undo");
    }
  });
  $("filter").addEventListener("input", render);
  $("filter").addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      $("filter").value = "";
      render();
    }
  });
  $("diagram-scope").addEventListener("change", render);
  $("operation-filter").addEventListener("input", renderChanges);
  $("select-matches").addEventListener("click", () => {
    if (busy || !capabilities.generation) return;
    for (const table of doc.tables.filter(matches))
      if (!table.draft) checked.add(table.name);
    send("edit", { doc, selection: [...checked], version });
  });
  $("clear-selection").addEventListener("click", () => {
    if (busy || !capabilities.generation) return;
    checked.clear();
    send("edit", { doc, selection: [], version });
  });
  function scale(delta) {
    zoom = Math.max(0.05, Math.min(1.5, zoom + delta));
    $("surface").style.transform = `scale(${zoom})`;
    $("zoom-level").textContent = Math.round(zoom * 100) + "%";
  }
  $("fit").addEventListener("click", () => {
    const visible = visibleTables();
    if (!visible.length) return;
    const left = Math.min(...visible.map((t) => t.position.x));
    const top = Math.min(...visible.map((t) => t.position.y));
    const right = Math.max(...visible.map((t) => t.position.x + 245));
    const bottom = Math.max(
      ...visible.map(
        (t) => t.position.y + 50 + Math.max(1, t.columns.length) * 34,
      ),
    );
    zoom = Math.min(
      1,
      ($("viewport").clientWidth - 30) / (right - left + 30),
      ($("viewport").clientHeight - 30) / (bottom - top + 30),
    );
    scale(0);
    $("surface").style.width =
      Math.max(
        parseFloat($("surface").style.width),
        right + $("viewport").clientWidth / zoom,
      ) + "px";
    $("surface").style.height =
      Math.max(
        parseFloat($("surface").style.height),
        bottom + $("viewport").clientHeight / zoom,
      ) + "px";
    $("viewport").scrollTo(
      Math.max(0, left * zoom - 15),
      Math.max(0, top * zoom - 15),
    );
  });
  $("zoom-in").addEventListener("click", () => scale(0.1));
  $("zoom-out").addEventListener("click", () => scale(-0.1));
  $("reset").addEventListener("click", () => {
    if (busy) return;
    zoom = 1;
    scale(0);
    change(() => {
      const visible = visibleTables();
      const shown = new Set(visible.map((table) => table.name));
      const hidden = doc.tables.filter((table) => !shown.has(table.name));
      const offset = hidden.length
        ? Math.max(
            ...hidden.map(
              (table) =>
                table.position.y + 50 + Math.max(1, table.columns.length) * 34,
            ),
          ) + 85
        : 0;
      for (const table of visible) delete table.position;
      visible.forEach((table, index) => {
        position(table, index, visible).y += offset;
      });
    });
  });
  window.addEventListener("message", (event) => {
    const message = event.data;
    if (!message || typeof message.type !== "string") return;
    if (message.type === "document") {
      try {
        const nextVersion = message.version ?? version;
        if (nextVersion !== version) {
          codeFiles = [];
          $("query-csv").disabled = true;
          $("query-grid").querySelector("thead").replaceChildren();
          $("query-grid").querySelector("tbody").replaceChildren();
          $("query-sql").textContent = "";
          $("query-note").textContent =
            "Design version changed. Run the query again.";
          $("code-file").replaceChildren();
          $("code-file").disabled = true;
          $("code-output").textContent =
            "Design changed. Preview selected live tables again for current Rust output.";
        }
        doc = M.validate(message.doc);
        diagrams = message.diagrams || diagrams;
        activeDiagram = message.activeDiagram || activeDiagram;
        if (!diagrams.some((diagram) => diagram.id === activeDiagram))
          activeDiagram = "all";
        capabilities = message.capabilities || {
          label: "PostgreSQL",
          kind: "relational",
          editable: true,
        };
        targetLabel =
          message.target ||
          (message.live
            ? "Connected PostgreSQL · " + doc.schema
            : "Offline design · " + doc.schema);
        catalogAt = message.catalogAt || null;
        live = !!message.live;
        version = message.version ?? version;
        pending = message.pending || null;
        if (!doc.tables.some((t) => t.name === selected))
          selected = doc.tables[0]?.name;
        checked = new Set(
          message.generation?.tables ||
            doc.tables.filter((t) => !t.draft).map((t) => t.name),
        );
        remember();
        render();
        if (message.target) $("source").textContent = message.target;
        if (!received) {
          status("Design ready. Save/undo/reopen are handled by VS Code.");
          received = true;
        }
      } catch (error) {
        status(error.message, true);
      }
    } else if (message.type === "comparison") {
      if (message.version !== version) return;
      comparison = { ...message.report, label: message.label };
      comparisonSignature = signature(doc);
      renderComparison();
      showView("compare");
    } else if (message.type === "query") {
      if (message.version !== version) return;
      const head = $("query-grid").querySelector("thead"),
        body = $("query-grid").querySelector("tbody");
      head.replaceChildren();
      body.replaceChildren();
      const row = document.createElement("tr");
      for (const name of message.data.columns) {
        const heading = text("th", name);
        heading.scope = "col";
        row.append(heading);
      }
      head.append(row);
      for (const values of message.data.rows) {
        const row = document.createElement("tr");
        for (const value of values)
          row.append(
            text(
              "td",
              value == null ? "NULL" : value,
              value == null ? "null" : "",
            ),
          );
        body.append(row);
      }
      $("query-note").textContent =
        `${message.data.rows.length} rows. ${message.data.note}`;
      $("query-sql").textContent =
        message.data.sql +
        (message.data.parameters?.length
          ? "\nParameters: " + JSON.stringify(message.data.parameters)
          : "");
      $("query-csv").disabled = false;
      showView("query");
      $("query-grid").scrollIntoView({ block: "nearest" });
    } else if (message.type === "sampling") {
      $("data-cancel").hidden = !message.running;
    } else if (message.type === "data") {
      if (
        message.requestId !== sampleRequest ||
        message.version !== version ||
        message.table !== selected
      )
        return;
      $("data-note").textContent =
        message.error || message.data?.note || "Read-only results.";
      const head = $("data-grid").querySelector("thead"),
        body = $("data-grid").querySelector("tbody");
      head.replaceChildren();
      body.replaceChildren();
      if (message.error) return;
      const columns = (message.data?.columns || []).slice(0, 100),
        rows = (message.data?.rows || []).slice(0, 10);
      const heading = document.createElement("tr");
      for (const name of columns) {
        const th = text("th", String(name));
        th.scope = "col";
        heading.append(th);
      }
      head.append(heading);
      for (const row of rows) {
        const tr = document.createElement("tr");
        for (let i = 0; i < columns.length; i++)
          tr.append(
            text(
              "td",
              row[i] == null ? "NULL" : String(row[i]).slice(0, 1000),
              row[i] == null ? "null" : "",
            ),
          );
        body.append(tr);
      }
      if (!rows.length) $("data-note").textContent += " No rows returned.";
    } else if (message.type === "plan") {
      reviewedPlan = message.plan;
      reviewedSignature = signature(doc);
      renderChanges();
      showView("changes");
    } else if (message.type === "code") {
      if (message.version !== version) return;
      codeFiles = message.files;
      $("code-file").replaceChildren(
        ...codeFiles.map((file) => new Option(file.name, file.name)),
      );
      $("code-file").disabled = !codeFiles.length;
      $("open-code").disabled = !codeFiles.length;
      $("code-output").textContent = codeFiles[0]?.contents || "No Rust files.";
      showView("code");
    } else if (message.type === "generated") {
      $("generation-result").textContent =
        "Generated into " +
        message.output +
        ". Next: open the setup guide, then check your Cargo project.";
      $("setup-code").disabled = false;
      showView("code");
    } else if (message.type === "history") {
      $("history-list").replaceChildren();
      if (!message.history.length)
        $("history-list").textContent =
          "No migrations have been applied for this design.";
      for (const entry of message.history) {
        const row = text(
          "div",
          entry.id + " · " + entry.description,
          "operation-row",
        );
        row.append(text("small", entry.appliedAt + " · " + entry.checksum));
        $("history-list").append(row);
      }
      showView("history");
    } else if (message.type === "status" || message.type === "error") {
      status(message.text, message.type === "error");
      if (message.type === "error" && activeView === "query")
        $("query-note").textContent = message.text;
    } else if (message.type === "busy") {
      setBusy(true);
      $("operation").hidden = !message.label;
      $("operation-label").textContent = message.label || "Working…";
      $("operation-cancel").hidden = !message.cancellable;
      $("operation-cancel").disabled = false;
    } else if (message.type === "idle") {
      setBusy(false);
      if ($("status").textContent.startsWith("Working…")) status("Ready.");
    }
  });
  try {
    M.validate(doc);
  } catch {
    doc = M.example();
  }
  render();
  showView(activeView);
  setBusy(true);
  status("Working… starting designer.");
  api.postMessage({ type: "ready" });
})();
