const path = require("node:path");
const { directoryScope } = require("./path-query");

function directoryPathsForEvent(event, selection) {
  const target = event?.target;
  const entry = selection?.getEntryForTarget?.(target);
  if (entry) {
    if (entry.kind === "synthetic-root") return [];
    const selected = selection.getSelectionSnapshot?.()?.entries ?? [];
    if (selected.some(({ path }) => path === entry.path)) {
      return selected.filter(({ kind }) => kind === "directory").map(({ path }) => path);
    }
    return entry.kind === "directory" ? [entry.path] : [];
  }

  let editor = lumine.workspace.getTextEditorForElement(target, { includeMini: false });
  if (editor && lumine.textEditors.roleFor(editor) === "fragment") editor = null;
  editor ??= event?.context
    ? (event.context.fileEditor ?? event.context.editor)
    : lumine.workspace.getWindowForElement(target)?.getEditorContainer().getActiveFileTextEditor();
  const filePath = editor?.getPath?.();
  return filePath ? [path.dirname(filePath)] : [];
}

function searchDirectoriesForEvent(event, selection) {
  const roots = lumine.project.getPaths() ?? [];
  // Availability uses lexical paths so it can resolve a folder without any I/O.
  return directoryPathsForEvent(event, selection).filter((directory) =>
    directoryScope(directory, roots),
  );
}

module.exports = { searchDirectoriesForEvent };
