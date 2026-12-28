/* The VS Code API and connection details never enter the document model. */
(() => {
  "use strict";
  const api = acquireVsCodeApi();
  const M = globalThis.OrmModel;
  const $ = (id) => document.getElementById(id);
  let doc = api.getState()?.doc || M.example();
  let selected = doc.tables[0]?.name;
  let checked = new Set(doc.tables.filter((t) => !t.draft).map((t) => t.name));
  let live = false;
  let zoom = 1;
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
  }
  function remember() {
    api.setState({ doc });
  }
  function change(action) {
    const backup = structuredClone(doc);
    try {
      action();
      M.validate(doc);
      remember();
      render();
      status("Design updated · preview SQL to review your additions.");
    } catch (error) {
      doc = backup;
      render();
      status(error.message, true);
    }
  }
  function send(type, extra = {}) {
    api.postMessage({ type, ...extra });
    status("Working…");
  }
  async function ask(label, value = "", confirmOnly = false) {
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
  async function replaceSafe(action) {
    if (
      doc.tables.some((t) => t.draft || t.columns.some((c) => c.draft)) &&
      !(await ask(
        "Replace this design? Save it first to keep pending additions.",
        "",
        true,
      ))
    )
      return;
    await action();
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
  function position(table, index) {
    if (
      !table.position ||
      !Number.isFinite(table.position.x) ||
      !Number.isFinite(table.position.y)
    ) {
      let y = 45;
      for (let row = 0; row < Math.floor(index / 2); row++)
        y +=
          Math.max(
            ...doc.tables
              .slice(row * 2, row * 2 + 2)
              .map((t) => 44 + Math.max(1, t.columns.length) * 34),
          ) + 85;
      table.position = { x: 45 + (index % 2) * 330, y };
    }
    return table.position;
  }
  function relations() {
    const svg = $("relations");
    svg.replaceChildren();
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
      const from = doc.tables.find((t) => t.name === edge.from),
        to = doc.tables.find((t) => t.name === edge.to);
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
      curve.setAttribute("class", "relation");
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
    selected = name;
    render();
  }
  function render() {
    $("schema-name").textContent = doc.schema;
    $("table-count").textContent = doc.tables.length;
    $("summary").textContent =
      `${doc.tables.length} tables · ${doc.tables.reduce((n, t) => n + t.columns.length, 0)} columns · ${doc.tables.filter((t) => t.draft).length} new tables`;
    $("source").textContent = live
      ? "Live PostgreSQL + local draft"
      : "Local design · SQL preview";
    $("connection-label").textContent = live
      ? "Connected · catalog only"
      : "Design locally";
    $("generate").disabled = !live || checked.size === 0;
    $("tables").replaceChildren();
    $("cards").replaceChildren();
    const query = $("filter").value.toLowerCase();
    doc.tables.forEach((table, index) => {
      if (table.name.toLowerCase().includes(query)) {
        const row = text(
          "div",
          "",
          "table-entry" + (selected === table.name ? " active" : ""),
        );
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.checked = checked.has(table.name);
        checkbox.disabled = !!table.draft;
        checkbox.setAttribute("aria-label", "Generate " + table.name);
        checkbox.addEventListener("change", () => {
          checkbox.checked
            ? checked.add(table.name)
            : checked.delete(table.name);
          $("generate").disabled = !live || !checked.size;
        });
        const button = text("button", table.name);
        button.addEventListener("click", () => choose(table.name));
        row.append(checkbox, button, text("small", table.columns.length));
        $("tables").append(row);
      }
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
        text("small", table.draft ? "NEW" : "TABLE", "tag"),
      );
      title.setAttribute("aria-label", "Select or drag " + table.name);
      title.addEventListener("keydown", (event) => {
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
        }
      });
      title.addEventListener("pointerdown", (event) => {
        if (event.button !== 0) return;
        selected = table.name;
        const start = { x: event.clientX, y: event.clientY };
        const initialX = point.x,
          initialY = point.y;
        title.setPointerCapture(event.pointerId);
        const move = (e) => {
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
        card.append(text("div", "Add your first column →", "empty-card"));
      $("cards").append(card);
    });
    $("surface").style.width =
      Math.max(2000, ...doc.tables.map((t) => t.position.x + 350)) + "px";
    $("surface").style.height =
      Math.max(
        1600,
        ...doc.tables.map((t) => t.position.y + 150 + t.columns.length * 34),
      ) + "px";
    relations();
    inspector();
  }
  function inspector() {
    const table = doc.tables.find((t) => t.name === selected);
    $("selected-name").textContent = table?.name || "Select a table";
    $("selected-info").textContent = table
      ? table.draft
        ? "New table · edit this draft before exporting SQL."
        : "Existing table · add columns without changing the live database."
      : "Select a card or add a table.";
    $("column-list").replaceChildren();
    $("column-form").hidden = !table;
    $("remove-table").hidden = !table?.draft;
    $("primary-key").disabled = !table?.draft;
    if (!table?.draft) $("primary-key").checked = false;
    for (const col of table?.columns || []) {
      const row = text("div", "", "field-row");
      const info = text("div", "");
      info.append(
        text("strong", col.name),
        text(
          "small",
          col.dataType +
            " · " +
            (col.nullable ? "nullable" : "required") +
            (col.identity ? " · identity" : "") +
            (key(table, col) ? " · " + key(table, col) : ""),
        ),
      );
      row.append(info);
      if (table.draft || col.draft) {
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
        const unique = target.draft
          ? target.columns.filter((c) => c.primaryKey).length === 1 &&
            col.primaryKey
          : doc.catalog.keys.some(
              (k) =>
                k.schema === doc.schema &&
                k.table === target.name &&
                k.columns.length === 1 &&
                k.columns[0] === col.name,
            );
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
    change(() => {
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
      table.columns.push(col);
    });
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
      selected = name;
    });
  });
  $("remove-table").addEventListener("click", () =>
    change(() => {
      doc.tables = doc.tables.filter((t) => t.name !== selected);
      selected = doc.tables[0]?.name;
    }),
  );
  $("new").addEventListener("click", () =>
    replaceSafe(async () => {
      const schema = await ask("PostgreSQL schema name", "public");
      if (!schema) return;
      try {
        M.identifier(schema);
        doc = M.empty(schema);
        selected = null;
        checked.clear();
        live = false;
        remember();
        render();
      } catch (error) {
        status(error.message, true);
      }
    }),
  );
  $("example").addEventListener("click", () =>
    replaceSafe(() => {
      doc = M.example();
      selected = "orders";
      checked.clear();
      live = false;
      remember();
      render();
    }),
  );
  for (const action of ["connect", "open"])
    $(action).addEventListener("click", () => replaceSafe(() => send(action)));
  $("save").addEventListener("click", () => send("save", { doc }));
  $("sql").addEventListener("click", () => send("sql", { doc }));
  $("generate").addEventListener("click", () =>
    send("generate", { tables: [...checked] }),
  );
  $("filter").addEventListener("input", render);
  function scale(delta) {
    zoom = Math.max(0.5, Math.min(1.5, zoom + delta));
    $("surface").style.transform = `scale(${zoom})`;
    $("zoom-level").textContent = Math.round(zoom * 100) + "%";
  }
  $("zoom-in").addEventListener("click", () => scale(0.1));
  $("zoom-out").addEventListener("click", () => scale(-0.1));
  $("reset").addEventListener("click", () => {
    for (const table of doc.tables) delete table.position;
    zoom = 1;
    scale(0);
    render();
    remember();
  });
  window.addEventListener("message", (event) => {
    const message = event.data;
    if (!message || typeof message.type !== "string") return;
    if (message.type === "document") {
      try {
        doc = M.validate(message.doc);
        live = !!message.live;
        selected = doc.tables[0]?.name;
        checked = new Set(
          doc.tables.filter((t) => !t.draft).map((t) => t.name),
        );
        remember();
        render();
        status("Schema loaded.");
      } catch (error) {
        status(error.message, true);
      }
    } else if (message.type === "status" || message.type === "error")
      status(message.text, message.type === "error");
    else if (message.type === "idle" && $("status").textContent === "Working…")
      status("Ready.");
  });
  try {
    M.validate(doc);
  } catch {
    doc = M.example();
  }
  render();
  api.postMessage({ type: "ready" });
})();
