const { isDeepStrictEqual } = require("node:util");
const { Emitter, Range } = require("lumine");
const escapeHelper = require("./escape-helper");
const { parsePathQuery } = require("./path-query");

// The common single-line result needs neither a pair of temporary arrays
// nor a regular expression split for each occurrence.
const splitLines = (text) => (/[\r\n]/.test(text) ? text.split(/\r\n|\n|\r/) : null);

// Report once per operation, even if its results tab was pinned while it ran.
// Paths and diagnostics belong in the literal details, outside Markdown.
function reportErrors(title, errors, description) {
  if (!errors?.length) return;
  const detail = errors
    .map(({ path, message }) => (path && !message.includes(path) ? `${path}\n${message}` : message))
    .join("\n\n");
  lumine.notifications.addError(title, { detail, description, persistent: true });
}

function projectSearchSettings(findOptions, options) {
  const projectPaths = lumine.project.getPaths().slice();
  const config = lumine.config;
  const useCoreIgnoredNames = options.useCoreIgnoredNames ?? findOptions.useCoreIgnoredNames;

  return {
    projectPaths,
    useRegex: options.useRegex ?? findOptions.useRegex,
    wholeWord: options.wholeWord ?? findOptions.wholeWord,
    caseSensitive: options.caseSensitive ?? findOptions.caseSensitive,
    coreIgnoredNames: useCoreIgnoredNames ? (config.get("core.ignoredNames") ?? []).slice() : [],
    followSymlinks: config.get("core.followSymlinks"),
    scanOptions: {
      ignoredNames: useCoreIgnoredNames
        ? (config.get("search-panel.ignoredNames") ?? []).slice()
        : [],
      useCoreIgnoredNames,
      excludeVcsIgnoredPaths:
        options.excludeVcsIgnoredPaths ??
        findOptions.excludeVcsIgnoredPaths ??
        config.get("core.excludeVcsIgnoredPaths") ??
        true,
      leadingContextLineCount: config.get("search-panel.searchContextLineCountBefore"),
      trailingContextLineCount: config.get("search-panel.searchContextLineCountAfter"),
      PCRE2: config.get("search-panel.enablePCRE2"),
    },
  };
}

// Ripgrep reports one range per occurrence. Keep those records as the
// backing store for ordinary files. Multiline and custom ranges still need
// the general fragment projection below.
function singleLineFile(matches) {
  let previous;
  for (const { range, lineText, matchText } of matches) {
    if (
      !Array.isArray(range?.[0]) ||
      !Array.isArray(range[1]) ||
      !Number.isInteger(range[0][0]) ||
      range[0][0] !== range[1][0] ||
      !Number.isInteger(range[0][1]) ||
      !Number.isInteger(range[1][1]) ||
      range[0][1] > range[1][1] ||
      typeof lineText !== "string" ||
      typeof matchText !== "string" ||
      /[\r\n]/.test(matchText)
    )
      return false;
    if (previous !== lineText && /[\r\n]/.test(lineText)) return false;
    previous = lineText;
  }
  return true;
}

class Result {
  static create(result) {
    if (result && result.matches && result.matches.length) {
      if (Array.isArray(result.matches) && singleLineFile(result.matches))
        return new SingleLineResult(result);
      const matches = [];
      let matchCount = 0;
      let previousText, linesSplit;

      for (let sourceIndex = 0; sourceIndex < result.matches.length; sourceIndex++) {
        const m = result.matches[sourceIndex];
        const { matchText, lineText } = m;
        // Handle missing matchText or lineText (may come from different search backends)
        if (matchText == null || lineText == null) {
          continue;
        }

        const range = Range.fromObject(m.range);
        const matchSplit = splitLines(matchText);
        // Ripgrep shares a potentially very long source line across all of
        // its matches. Split it once, even when it contains thousands of hits.
        if (lineText !== previousText) {
          previousText = lineText;
          linesSplit = splitLines(lineText);
        }
        const endRow =
          range.end.column === 0 && range.end.row > range.start.row
            ? range.end.row - 1
            : range.end.row;
        const firstMatchIndex = matches.length;

        // If the result spans across multiple lines, process each of
        // them separately by creating separate `matches` objects for
        // each line on the match.
        for (let row = range.start.row; row <= endRow; row++) {
          const offset = row - range.start.row;
          if (offset >= (linesSplit?.length ?? 1) || offset >= (matchSplit?.length ?? 1)) break;
          const line = linesSplit ? linesSplit[offset] : lineText;

          // Adapt the range column number based on which line we're at:
          // - the first line of a multiline result will always start at the range start
          //   and will end at the end of the line.
          // - middle lines will start at 0 and end at the end of the line
          // - last line will start at 0 and end at the range end.
          const startColumn = row === range.start.row ? range.start.column : 0;
          const endColumn = row === range.end.row ? range.end.column : line.length;

          const fragment = {
            matchText: matchSplit ? matchSplit[offset] : matchText,
            lineText: line,
            lineTextOffset: row === range.start.row ? (m.lineTextOffset ?? 0) : 0,
            range: {
              start: {
                row,
                column: startColumn,
              },
              end: {
                row,
                column: endColumn,
              },
            },
            leadingContextLines: row === range.start.row ? (m.leadingContextLines ?? []) : [],
            trailingContextLines: row === endRow ? (m.trailingContextLines ?? []) : [],
          };
          if (result.previewReplacement && row === range.start.row)
            fragment.sourceIndex = sourceIndex;
          matches.push(fragment);
        }

        if (matches.length > firstMatchIndex) {
          matchCount++;
        }
      }

      return matches.length > 0
        ? new Result({ filePath: result.filePath, matches, matchCount, sourceResult: result })
        : null;
    } else {
      return null;
    }
  }

  constructor(result) {
    Object.assign(this, result);
  }
}

class SingleLineResult extends Result {
  constructor(sourceResult) {
    super({
      filePath: sourceResult.filePath,
      matchCount: sourceResult.matches.length,
      sourceResult,
    });
  }

  get lineMatches() {
    return this.expanded ?? this.sourceResult.matches;
  }

  // The provider owns the original occurrence indices used for replacement.
  fragments(from, to) {
    if (this.expanded) return this.expanded.slice(from, to);
    const matches = [];
    for (let i = from; i < to; i++) {
      const m = this.sourceResult.matches[i];
      const [[row, start], [, end]] = m.range;
      const fragment = {
        matchText: m.matchText,
        lineText: m.lineText,
        lineTextOffset: m.lineTextOffset ?? 0,
        range: { start: { row, column: start }, end: { row, column: end } },
        leadingContextLines: m.leadingContextLines ?? [],
        trailingContextLines: m.trailingContextLines ?? [],
      };
      if (this.sourceResult.previewReplacement) fragment.sourceIndex = i;
      matches.push(fragment);
    }
    return matches;
  }

  get matches() {
    return (this.expanded ??= this.fragments(0, this.matchCount));
  }

  set matches(matches) {
    this.expanded = matches;
  }
}

module.exports = class ResultsModel {
  constructor(findOptions, sorting) {
    this.sorting = sorting;
    this.findOptions = findOptions;
    this.emitter = new Emitter();
    this.destroyed = false;
    this.viewOwners = new Set();

    this.clear();
  }

  onDidChangeFileOrder(callback) {
    return this.emitter.on("did-change-file-order", callback);
  }

  onDidClear(callback) {
    return this.emitter.on("did-clear", callback);
  }

  onDidClearSearchState(callback) {
    return this.emitter.on("did-clear-search-state", callback);
  }

  onDidClearReplacementState(callback) {
    return this.emitter.on("did-clear-replacement-state", callback);
  }

  onDidSearchPaths(callback) {
    return this.emitter.on("did-search-paths", callback);
  }

  onDidNoopSearch(callback) {
    return this.emitter.on("did-noop-search", callback);
  }

  onDidStartSearching(callback) {
    return this.emitter.on("did-start-searching", callback);
  }

  onDidCancelSearching(callback) {
    return this.emitter.on("did-cancel-searching", callback);
  }

  onDidFinishSearching(callback) {
    return this.emitter.on("did-finish-searching", callback);
  }

  onDidStartReplacing(callback) {
    return this.emitter.on("did-start-replacing", callback);
  }

  onDidFinishReplacing(callback) {
    return this.emitter.on("did-finish-replacing", callback);
  }

  onDidSearchPath(callback) {
    return this.emitter.on("did-search-path", callback);
  }

  onDidReplacePath(callback) {
    return this.emitter.on("did-replace-path", callback);
  }

  onDidAddResult(callback) {
    return this.emitter.on("did-add-result", callback);
  }

  onDidSetResult(callback) {
    return this.emitter.on("did-set-result", callback);
  }

  onDidRemoveResult(callback) {
    return this.emitter.on("did-remove-result", callback);
  }

  clear() {
    this.clearSearchState();
    this.clearReplacementState();
    this.emitter.emit("did-clear", this.getResultsSummary());
  }

  clearSearchState() {
    this.searchGeneration = (this.searchGeneration || 0) + 1;
    this.setActive(false);
    this.pathCount = 0;
    this.matchCount = 0;
    this.regex = null;
    this.results = {};
    this.searchErrors = null;
    this.lastFindPattern = null;
    this.lastPathQuery = null;
    this.lastSearchSettings = null;

    const previous = this.inProgressSearchPromise;
    this.inProgressSearchPromise = null;
    previous?.cancel();

    this.emitter.emit("did-clear-search-state", this.getResultsSummary());
  }

  clearReplacementState() {
    this.replacePattern = null;
    this.replacedPathCount = null;
    this.replacementCount = null;
    this.replacementErrors = null;
    this.emitter.emit("did-clear-replacement-state", this.getResultsSummary());
  }

  shouldRerunSearch(findPattern, pathQuery, options, settings) {
    return (
      !options.onlyRunIfChanged ||
      findPattern == null ||
      findPattern !== this.lastFindPattern ||
      pathQuery !== this.lastPathQuery ||
      !isDeepStrictEqual(settings, this.lastSearchSettings)
    );
  }

  async search(findPattern, pathQuery, replacePattern, options = {}) {
    if (this.destroyed) return;
    const settings = projectSearchSettings(this.findOptions, options);
    if (!this.shouldRerunSearch(findPattern, pathQuery, options, settings)) {
      this.setActive(true);
      this.emitter.emit("did-noop-search");
      return Promise.resolve();
    }

    const { keepReplacementState } = options;
    if (keepReplacementState) {
      this.clearSearchState();
    } else {
      this.clear();
    }
    const generation = this.searchGeneration;
    const current = () => !this.destroyed && generation === this.searchGeneration;

    this.findOptions.set({ findPattern, replacePattern, ...options });
    this.regex = this.findOptions.getFindPatternRegex();
    this.lastFindPattern = findPattern;
    this.lastPathQuery = pathQuery;

    this.setActive(true);
    const scanScope = parsePathQuery(pathQuery, settings.projectPaths);

    const onPathsSearched = (numberOfPathsSearched) => {
      if (current()) {
        this.emitter.emit("did-search-paths", numberOfPathsSearched);
      }
    };

    const promise = lumine.workspace.scan(
      this.regex,
      {
        ...scanScope,
        ...settings.scanOptions,
        onPathsSearched,
        prepareReplacement: true,
      },
      (result, error) => {
        if (!current()) {
          return;
        }
        if (result) {
          this.setResult(result.filePath, Result.create(result));
        } else {
          (this.searchErrors ??= []).push(error);
        }
      },
    );
    if (!current()) {
      promise.cancel();
      return;
    }
    this.lastSearchSettings = settings;
    this.inProgressSearchPromise = promise;
    this.emitter.emit("did-start-searching", promise);
    let message;
    try {
      message = await promise;
    } catch (error) {
      if (!current() || this.inProgressSearchPromise !== promise) return;
      this.inProgressSearchPromise = null;
      this.clearSearchState();
      throw error;
    }
    if (!current() || this.inProgressSearchPromise !== promise) return;

    this.inProgressSearchPromise = null;
    // Only a complete scan can be reused or authorize Replace All.
    if (message === "cancelled" || this.searchErrors) this.lastPathQuery = null;
    if (message === "cancelled") {
      this.emitter.emit("did-cancel-searching");
    } else {
      reportErrors(
        "Project search is incomplete",
        this.searchErrors,
        "Some paths could not be searched. Resolve or exclude them and search again to enable Replace All.",
      );
      this.emitter.emit("did-finish-searching", this.getResultsSummary());
    }
  }

  replace(replacePattern, replacementPaths) {
    if (
      !this.lastFindPattern ||
      this.lastPathQuery === null ||
      this.regex == null ||
      this.inProgressSearchPromise ||
      this.replacing
    ) {
      return;
    }
    const generation = this.searchGeneration;
    const current = () => !this.destroyed && generation === this.searchGeneration;
    const findPattern = this.lastFindPattern;
    const pathQuery = this.lastPathQuery;

    this.findOptions.set({ replacePattern });

    const replacementText = this.resolveReplacementText(replacePattern);

    this.setActive(false); // not active until the search is finished
    // Keep the summary tied to the submitted replacement if the user
    // edits the field while files are still being written.
    this.replacePattern = replacePattern;
    this.replacedPathCount = 0;
    this.replacementCount = 0;
    this.replacementErrors = null;

    const results = replacementPaths
      .map((filePath) => this.getResult(filePath)?.sourceResult)
      .filter(Boolean);
    this.replacing = true;
    const promise = lumine.workspace.replaceSearchResults(
      replacementText,
      results,
      (result, error) => {
        if (!current()) {
          return;
        }
        if (result) {
          if (result.replacements) {
            this.replacedPathCount++;
            this.replacementCount += result.replacements;
          }
          this.emitter.emit("did-replace-path", result);
        } else {
          (this.replacementErrors ??= []).push(error);
        }
      },
    );

    this.emitter.emit("did-start-replacing", promise);
    return promise
      .catch((error) => {
        // A worker can fail after writing some files. Refresh the preview
        // from disk even when the last write was never acknowledged.
        if (current()) (this.replacementErrors ??= []).push(error);
      })
      .then(() => {
        if (!current()) {
          return;
        }
        reportErrors("Some project files could not be updated", this.replacementErrors);
        this.emitter.emit("did-finish-replacing", this.getResultsSummary());
        return this.search(findPattern, pathQuery, this.findOptions.replacePattern, {
          keepReplacementState: true,
        }).catch((error) => {
          if (this.destroyed) return;
          this.clear();
          reportErrors("Could not refresh project search results", [error]);
        });
      })
      .finally(() => {
        this.replacing = false;
      });
  }

  resolveReplacementText(replacementText) {
    return this.findOptions.useRegex && replacementText != null
      ? escapeHelper.unescapeEscapeSequence(replacementText)
      : replacementText;
  }

  setActive(isActive) {
    if (this.destroyed || (isActive && !this.findOptions.findPattern)) {
      return;
    }

    this.active = isActive;
  }

  retainView(owner) {
    if (this.destroyed) throw new Error("The search results have been destroyed");
    this.viewOwners.add(owner);
    this.setActive(true);
  }

  releaseView(owner) {
    this.viewOwners.delete(owner);
    this.setActive(this.viewOwners.size > 0);
  }

  getActive() {
    return this.active;
  }

  getFindOptions() {
    return this.findOptions;
  }

  getLastFindPattern() {
    return this.lastFindPattern;
  }

  getResultsSummary() {
    const findPattern =
      this.lastFindPattern != null ? this.lastFindPattern : this.findOptions.findPattern;
    return {
      findPattern,
      replacePattern: this.replacePattern ?? this.findOptions.replacePattern,
      pathCount: this.pathCount,
      matchCount: this.matchCount,
      searchErrors: this.searchErrors,
      replacedPathCount: this.replacedPathCount,
      replacementCount: this.replacementCount,
      replacementErrors: this.replacementErrors,
    };
  }

  getPathCount() {
    return this.pathCount;
  }

  getMatchCount() {
    return this.matchCount;
  }

  getPaths() {
    return Object.keys(this.results);
  }

  getResult(filePath) {
    return this.results[filePath];
  }

  setResult(filePath, result) {
    if (result == null) {
      return this.removeResult(filePath);
    }
    if (!this.results[filePath]) {
      return this.addResult(filePath, result);
    }

    this.matchCount += result.matchCount - this.results[filePath].matchCount;

    this.results[filePath] = result;
    this.emitter.emit("did-set-result", { filePath, result });
  }

  addResult(filePath, result) {
    this.pathCount++;
    this.matchCount += result.matchCount;

    this.results[filePath] = result;
    this.emitter.emit("did-add-result", { filePath, result });
  }

  removeResult(filePath) {
    if (!this.results[filePath]) {
      return;
    }

    this.pathCount--;
    this.matchCount -= this.results[filePath].matchCount;

    const result = this.results[filePath];
    delete this.results[filePath];
    this.emitter.emit("did-remove-result", { filePath, result });
  }

  destroy() {
    if (this.destroyed) {
      return;
    }

    this.destroyed = true;
    this.active = false;
    this.inProgressSearchPromise?.cancel();
    this.inProgressSearchPromise = null;
    this.emitter.dispose();
  }
};

// Exported for tests
module.exports.Result = Result;
