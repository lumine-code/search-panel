const path = require("node:path");

function directoryPathForEvent(event) {
  const target = event?.target;
  const element = target?.nodeType === 1 ? target : target?.parentElement;
  const directory = element?.closest?.(".tree-view li.directory");
  if (directory) return directory.querySelector(":scope > .list-item")?.dataset.path;
  let editor = lumine.workspace.getTextEditorForElement(target, { includeMini: false });
  if (editor && lumine.textEditors.roleFor(editor) === "fragment") editor = null;
  editor ??= event?.context
    ? (event.context.fileEditor ?? event.context.editor)
    : lumine.workspace.getWindowForElement(target)?.getEditorContainer().getActiveFileTextEditor();
  const filePath = editor?.getPath?.();
  return filePath ? path.dirname(filePath) : null;
}

function directoryScopeForEvent(event) {
  const directoryPath = directoryPathForEvent(event);
  if (!directoryPath || !path.isAbsolute(directoryPath)) return null;

  // Availability uses lexical paths so it can resolve a folder without any I/O.
  let scope = null;
  for (const rootPath of lumine.project.getPaths() ?? []) {
    if (!path.isAbsolute(rootPath)) continue;
    const relativePath = path.relative(rootPath, directoryPath);
    if (
      path.isAbsolute(relativePath) ||
      relativePath === ".." ||
      relativePath.startsWith(`..${path.sep}`)
    )
      continue;
    if (scope === null || relativePath.length < scope.relativePath.length)
      scope = { kind: "literal-directory", rootPath, relativePath };
  }
  return scope;
}

module.exports = { directoryScopeForEvent };
