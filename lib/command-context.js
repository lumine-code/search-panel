const path = require("node:path");
const { directoryScope } = require("./path-query");

function directoryPathsForEvent(event, selection) {
  const target = event?.target;
  const element = target?.nodeType === 1 ? target : target?.parentElement;
  const entry = element?.closest?.(".tree-view li.directory, .tree-view li.file");
  if (entry) {
    if (entry.matches(".tree-view-special-root")) return [];
    const isDirectory = entry.matches(".directory");
    const clickedPath = isDirectory
      ? entry.querySelector(":scope > .list-item")?.dataset.path
      : entry.dataset.path;
    const selected = selection?.entries ?? [];
    if (selected.some(({ path }) => path === clickedPath)) {
      return selected.filter(({ kind }) => kind === "directory").map(({ path }) => path);
    }
    return isDirectory && clickedPath ? [clickedPath] : [];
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
