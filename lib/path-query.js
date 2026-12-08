const path = require("node:path");

const directorySymbols = /[\\,!*?{}[\]]/g;
const escapedDirectorySymbols = /\\([\\,!*?{}[\]nr])/g;
const windowsPathStart = /^(?:[a-z]:\\|\\\\)/i;
const pathTerms =
  path.sep === "\\" ? /\s*(?:(?:[a-z]:\\|\\\\)[^,]*|(?:\\[\\,]|[^,])+)/gi : /(?:\\[\\,]|[^,])+/g;

function formatDirectories(directories) {
  return directories
    .map((directory) => {
      const literal = directory.split(path.sep).join("/");
      const escaped = literal
        .replace(directorySymbols, "\\$&")
        .replace(/\r/g, "\\r")
        .replace(/\n/g, "\\n");
      // Keep trailing spaces in a folder name before the field's whitespace trim.
      return /\s$/.test(escaped) ? `${escaped}/` : escaped;
    })
    .join(", ");
}

function directoryScope(absolutePath, projectRoots) {
  if (!absolutePath || !path.isAbsolute(absolutePath)) return null;

  let scope = null;
  for (const rootPath of projectRoots) {
    if (!path.isAbsolute(rootPath)) continue;
    const relativePath = path.relative(rootPath, absolutePath);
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

function parsePathQuery(query, projectRoots) {
  const paths = [];
  let pathScopes;
  for (const entry of query.match(pathTerms) ?? []) {
    const pattern = entry.trim();
    // Pasted Windows paths can use native separators. Autofill uses forward
    // slashes so backslashes can escape symbols without looking like separators.
    const nativeWindowsPath = path.sep === "\\" && windowsPathStart.test(pattern);
    const glob = !nativeWindowsPath && /[*?{}[\]]/.test(pattern.replace(/\\[\s\S]/g, ""));
    if (path.isAbsolute(pattern) && !glob) {
      pathScopes ??= [];
      const directory = nativeWindowsPath
        ? pattern
        : pattern.replace(escapedDirectorySymbols, (_match, symbol) => {
            if (symbol === "n") return "\n";
            if (symbol === "r") return "\r";
            return symbol;
          });
      const scope = directoryScope(directory, projectRoots);
      if (scope) pathScopes.push(scope);
    } else if (pattern) {
      paths.push(pattern.replace(/\\,/g, ","));
    }
  }
  return pathScopes ? { pathScopes, paths } : { paths };
}

module.exports = { directoryScope, formatDirectories, parsePathQuery };
