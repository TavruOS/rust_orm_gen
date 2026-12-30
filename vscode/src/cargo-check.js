"use strict";
const path = require("node:path");

async function check(vscode, manifest, env, signal) {
  signal.throwIfAborted();
  const scope =
    vscode.workspace.getWorkspaceFolder?.(vscode.Uri.file(manifest)) ||
    vscode.workspace.workspaceFolders?.[0];
  if (!scope)
    throw Error(
      "Open your Cargo project folder in VS Code before checking it.",
    );
  if (
    vscode.tasks.taskExecutions?.some(
      (execution) =>
        execution.task.source === "Rust ORM" &&
        execution.task.execution?.args?.includes(manifest),
    )
  )
    throw Error(
      "A Rust ORM Cargo check for this manifest is already running. Wait for it to finish or stop it in Tasks.",
    );
  const task = new vscode.Task(
    { type: "process" },
    scope,
    "Cargo check",
    "Rust ORM",
    new vscode.ProcessExecution(
      "cargo",
      ["check", "--all-targets", "--manifest-path", manifest],
      { cwd: path.dirname(manifest), env },
    ),
    [],
  );
  task.presentationOptions = {
    reveal: vscode.TaskRevealKind.Always,
    panel: vscode.TaskPanelKind.Dedicated,
  };
  let execution, processListener, endListener, abort, exitCode;
  try {
    let finish;
    const early = [];
    const completed = new Promise((resolve) => {
      finish = resolve;
    });
    const ended = (event, code, complete) => {
      if (!execution) early.push([event, code, complete]);
      else if (event.execution === execution) {
        if (complete) finish(exitCode);
        else exitCode = code;
      }
    };
    processListener = vscode.tasks.onDidEndTaskProcess((event) =>
      ended(event, event.exitCode),
    );
    endListener = vscode.tasks.onDidEndTask((event) =>
      ended(event, undefined, true),
    );
    execution = await vscode.tasks.executeTask(task);
    for (const [event, code, complete] of early) ended(event, code, complete);
    abort = () => execution.terminate();
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) execution.terminate();
    const code = await completed;
    return code;
  } finally {
    if (abort) signal.removeEventListener("abort", abort);
    processListener?.dispose();
    endListener?.dispose();
  }
}
module.exports = { check };
