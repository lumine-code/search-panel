// A SearchTarget is the thing FindView searches and navigates. It abstracts away
// "what is being searched" so the buffer find UI can drive either a real text
// editor (EditorSearchTarget, below) or a custom view supplied by another
// package through the search.adapter contract (AdapterSearchTarget).
//
// The interface FindView depends on:
//   isUsable(): boolean
//   getFindOptions(): FindOptions
//   onDidUpdate(cb) / onDidError(cb) / onDidChangeCurrentResult(cb): Disposable
//   search(pattern, options?): void
//   patternMatchesEmptyString(pattern): boolean
//   getResultCount(): number
//   getCurrentResultIndex(): number            // -1 when nothing is current
//   hasSelectionMatchingResult(): boolean
//   selectNext(options?) / selectPrevious(options?) / selectFirstFromCursor(options?) / selectAll(options?)
//                                              -> { found, wrapped }  (wrapped: "up"|"down"|null)
//   replaceCurrentMatch(replaceText, direction): void   // direction: "next"|"previous"
//   replaceAll(replaceText): void
//   getSelectedText(): string
//   getWordUnderCursor(): string
//   getWrapIconHost(): HTMLElement | null

const { Disposable, CompositeDisposable, Emitter } = require("lumine");
const FindOptions = require("./find-options");
const { getSelectionText, getWordText } = require("./selection-query");

// Wraps a BufferSearch model (which tracks the active TextEditor) and implements
// the SearchTarget interface using buffer markers and editor selection/scroll.
// This is the behaviour the FindView used to implement inline; it is unchanged,
// only relocated behind the interface.
class EditorSearchTarget {
  constructor(model) {
    this.model = model; // BufferSearch
  }

  isUsable() {
    const editor = this.model.getEditor();
    return Boolean(editor && !editor.isDestroyed());
  }

  canReplace() {
    const editor = this.model.getEditor();
    return Boolean(editor && !editor.isDestroyed() && !editor.isReadOnly());
  }

  getFindOptions() {
    return this.model.getFindOptions();
  }

  getError() {
    return this.model.error ?? null;
  }

  onDidUpdate(callback) {
    return this.model.onDidUpdate(callback);
  }

  onDidError(callback) {
    return this.model.onDidError(callback);
  }

  onDidChangeCurrentResult(callback) {
    return this.model.onDidChangeCurrentResult(callback);
  }

  search(findPattern, options) {
    return this.model.search(findPattern, options);
  }

  prepareRegex() {
    if (this.isUsable()) return this.model.getEditor().getBuffer().prepareSearchWorker?.();
  }

  compileDraft(pattern) {
    const unicode = this.model.getEditor()?.getBuffer().hasAstral?.();
    return this.getFindOptions().getFindPatternRegex(unicode, pattern);
  }

  cancelDraft() {
    this.model.cancelDraft();
  }

  liveSearch(findPattern, regex) {
    if (regex) return this.model.previewRegex(findPattern, regex);
    return this.model.search(findPattern, undefined, { live: true });
  }

  refresh() {
    this.model.recreateMarkers();
  }

  patternMatchesEmptyString(findPattern) {
    return this.model.patternMatchesEmptyString(findPattern);
  }

  markers() {
    return this.model.markers || [];
  }

  getResultCount() {
    return this.model.getResultCount();
  }

  getCurrentResultIndex() {
    return this.model.getCurrentResultIndex();
  }

  isPending() {
    return Boolean(this.model.pending);
  }

  isPresentationUpdate() {
    return Boolean(this.model.presentationOnlyUpdate);
  }

  hasSelectionMatchingResult() {
    const editor = this.model.getEditor();
    if (!editor) return false;
    if (!editor.hasMultipleCursors())
      return Boolean(this.model.findMarker(editor.getSelectedBufferRange()));
    return editor
      .getSelections()
      .some((selection) => this.model.findMarker(selection.getBufferRange()));
  }

  // --- navigation -----------------------------------------------------------

  selectNext(options) {
    if (this.model.asyncSearch) return this.model.selectMatch("next", options);
    return this._selectAt(this._indexAfterCursor(false), options);
  }

  selectFirstFromCursor(options) {
    if (this.model.asyncSearch)
      return this.model.selectMatch("next", { ...options, inclusive: true, live: true });
    return this._selectAt(this._indexNearCursor(false, true, true), { ...options, flash: false });
  }

  selectPrevious(options) {
    if (this.model.asyncSearch) return this.model.selectMatch("previous", options);
    return this._selectAt(this._indexBeforeCursor(), options);
  }

  selectAll({ mode = "zone" } = {}) {
    if (this.model.asyncSearch) return this.model.selectAllMatches({ mode });
    const markers = this.markers();
    if (markers.length === 0) return { found: false, wrapped: null };
    const editor = this.model.getEditor();
    const ranges = markers.map((marker) => marker.getBufferRange());
    const after = this._indexAfterCursor(false);
    const scrollMarker = markers[(after && after.index) || 0];
    for (const range of ranges) {
      editor.unfoldBufferRow(range.start.row);
    }
    this.model.withResultSelection(() =>
      editor.setSelectedBufferRanges(ranges, { flash: true, autoscroll: false }),
    );
    editor.scrollToBufferPosition(scrollMarker.getStartBufferPosition(), { mode });
    return { found: true, wrapped: null };
  }

  _indexAfterCursor(indexIncluded = false) {
    return this._indexNearCursor(false, indexIncluded);
  }

  _indexBeforeCursor() {
    return this._indexNearCursor(true);
  }

  _indexNearCursor(backwards, inclusive = false, live = false) {
    const markers = this.markers();
    if (!this.model.getEditor() || !markers.length) return null;
    const { point, adjacent } = this.model.navigationAnchor(backwards, live);
    const includeAnchor = inclusive || adjacent;
    let low = 0,
      high = markers.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      const marker = markers[mid].bufferMarker;
      const edge = backwards ? marker.getEndPosition() : marker.getStartPosition();
      const order = edge.compare(point);
      if (order < 0 || (order === 0 && (backwards ? includeAnchor : !includeAnchor))) low = mid + 1;
      else high = mid;
    }
    const index = backwards ? low - 1 : low;
    if (index < 0) return { index: markers.length - 1, wrapped: "down" };
    if (index === markers.length) return { index: 0, wrapped: "up" };
    return { index, wrapped: null };
  }

  _selectAt(found, { mode = "zone", flash = true } = {}) {
    if (!found) return { found: false, wrapped: null };
    const markers = this.markers();
    const marker = markers[found.index];
    if (!marker) return { found: false, wrapped: null };

    const editor = this.model.getEditor();
    const bufferRange = marker.getBufferRange();
    const screenRange = marker.getScreenRange();
    const outOfView =
      screenRange.start.row < editor.getFirstVisibleScreenRow() ||
      screenRange.end.row > editor.getLastVisibleScreenRow();

    editor.unfoldBufferRow(bufferRange.start.row);
    this.model.withResultSelection(() =>
      editor.setSelectedBufferRange(bufferRange, { flash, autoscroll: false }),
    );
    editor.scrollToCursorPosition({ mode });
    return { found: true, wrapped: outOfView ? found.wrapped : null };
  }

  // --- replace --------------------------------------------------------------

  replaceCurrentMatch(replaceText, direction = "next") {
    if (!this.model.asyncSearch && this.model.getFindOptions().useRegex) {
      let marker = this.model.currentResultMarker;
      if (!marker) {
        const position =
          direction === "previous" ? this._indexBeforeCursor() : this._indexAfterCursor(true);
        marker = position && this.markers()[position.index];
      }
      if (!marker) return;
      const range = marker.getBufferRange();
      const buffer = this.model.getEditor().getBuffer();
      this.model.currentResult = {
        range,
        start: buffer.characterIndexForPosition(range.start),
        end: buffer.characterIndexForPosition(range.end),
      };
      return this.model.replaceAllMatches(replaceText, true);
    }
    if (this.model.asyncSearch)
      return (async () => {
        if (!this.model.currentResult) {
          const generation = this.model.searchGeneration;
          const result = await this.model.selectMatch(direction, { inclusive: true });
          if (!result.found || generation !== this.model.searchGeneration) return false;
        }
        return this.model.replaceAllMatches(replaceText, true);
      })();
    const markers = this.markers();
    if (markers.length === 0) return;
    let currentMarker = this.model.currentResultMarker;
    if (!currentMarker) {
      const position =
        direction === "previous" ? this._indexBeforeCursor() : this._indexAfterCursor(true);
      if (position) currentMarker = markers[position.index];
    }
    if (!currentMarker) return false;
    return this.model.replace([currentMarker], replaceText);
  }

  replaceAll(replaceText) {
    if (this.model.asyncSearch || this.model.getFindOptions().useRegex)
      return this.model.replaceAllMatches(replaceText);
    this.model.replace(this.markers(), replaceText);
  }

  // --- selection helpers ----------------------------------------------------

  isSelectionEmpty() {
    const editor = this.model.getEditor();
    if (!editor) return false;
    return !editor.hasNonEmptySelection();
  }

  getSelectedText(options) {
    return getSelectionText(this.model.getEditor(), options);
  }

  getWordUnderCursor() {
    return getWordText(this.model.getEditor());
  }

  getWrapIconHost() {
    const editor = this.model.getEditor();
    if (!editor) return null;
    const editorView = lumine.views.getView(editor);
    return editorView && editorView.parentNode ? editorView.parentNode : null;
  }
}

// Wraps a search adapter supplied by another package through the search.adapter
// service. The adapter owns matching, navigation, highlight
// and replace inside its own view; this target adapts it to the SearchTarget
// interface and supplies the shared FindOptions + regex helpers so the adapter
// doesn't have to reimplement option handling.
//
// Adapter contract (methods marked (opt) are optional):
//   search(findOptions): void                 // scan; emit "did-update"
//   onDidUpdate(cb) / onDidChangeCurrentResult(cb): Disposable
//   onDidError(cb): Disposable                 // (opt)
//   getResultCount(): number
//   getCurrentResultIndex(): number            // -1 when none
//   selectNext(options?) / selectPrevious(options?): { found, wrapped }
//   selectFirstFromCursor(options?) (opt) / selectAll(options?) (opt): { found, wrapped }
//   canReplace: boolean
//   replaceCurrentMatch(text, direction) (opt) / replaceAll(text) (opt)
//   hasSelectionMatchingResult() (opt) / isSelectionEmpty() (opt)
//   getSelectedText() (opt) / getWordUnderCursor() (opt)
//   getWrapIconHost() (opt): HTMLElement | null
class AdapterSearchTarget {
  constructor(adapter, findOptions) {
    this.adapter = adapter;
    this.findOptions = findOptions;
    this.searchedQuery = findOptions.findPattern ? null : findOptions.queryRevision;
    this.errors = new Emitter();
    this.operationGeneration = 0;
    this.error = null;
  }

  isUsable() {
    return true;
  }

  canReplace() {
    return Boolean(this.adapter.canReplace);
  }

  getFindOptions() {
    return this.findOptions;
  }

  getError() {
    return this.error;
  }

  onDidUpdate(callback) {
    return this.adapter.onDidUpdate(() => callback(this.getResultCount()));
  }

  onDidError(callback) {
    const report = (error) => {
      this.error = error;
      callback(error);
    };
    return new CompositeDisposable(
      this.errors.on("did-error", report),
      this.adapter.onDidError ? this.adapter.onDidError(report) : new Disposable(),
    );
  }

  onDidChangeCurrentResult(callback) {
    return this.adapter.onDidChangeCurrentResult(callback);
  }

  search(findPattern, otherOptions) {
    const options = { findPattern };
    Object.assign(options, otherOptions);
    this.findOptions.set(options);
    if (this.searchedQuery !== this.findOptions.queryRevision) return this.runSearch();
  }

  runSearch() {
    this.searchedQuery = this.findOptions.queryRevision;
    this.error = null;
    this.operationGeneration++;
    return this._invoke("search", this.findOptions);
  }

  // Re-run the current query when this target becomes active, so the adapter can
  // re-highlight in its now-visible view (mirrors buffer search re-running when
  // the active editor changes).
  refresh() {
    if (this.findOptions.findPattern) return this.runSearch();
  }

  // Called when this target stops being active (the active pane item changed),
  // so the adapter can clear its highlights, matching how a text editor's find
  // results disappear when you switch away.
  deactivate() {
    this.operationGeneration++;
    if (this.adapter.deactivate) {
      this.adapter.deactivate();
    }
  }

  patternMatchesEmptyString(findPattern) {
    const options = new FindOptions(this.findOptions.serialize());
    options.set({ findPattern });
    try {
      return options.getFindPatternRegex().test("");
    } catch {
      return false;
    }
  }

  getResultCount() {
    return this.adapter.getResultCount();
  }

  isPending() {
    return Boolean(this.adapter.isPending?.());
  }

  getCurrentResultIndex() {
    return this.adapter.getCurrentResultIndex();
  }

  hasSelectionMatchingResult() {
    return this.adapter.hasSelectionMatchingResult
      ? this.adapter.hasSelectionMatchingResult()
      : false;
  }

  isSelectionEmpty() {
    return this.adapter.isSelectionEmpty ? this.adapter.isSelectionEmpty() : true;
  }

  selectNext(options) {
    return this._normalize(this._invoke("selectNext", options));
  }

  selectPrevious(options) {
    return this._normalize(this._invoke("selectPrevious", options));
  }

  selectFirstFromCursor(options) {
    return this._normalize(
      this.adapter.selectFirstFromCursor
        ? this._invoke("selectFirstFromCursor", options)
        : this._invoke("selectNext", options),
    );
  }

  selectAll(options) {
    return this._normalize(this.adapter.selectAll ? this._invoke("selectAll", options) : null);
  }

  _invoke(method, ...args) {
    const generation = this.operationGeneration;
    const report = (error) => {
      if (
        generation === this.operationGeneration &&
        error.name !== "AbortError" &&
        error.code !== "ERR_STALE_EDIT" &&
        error.code !== "ERR_STALE_SEARCH"
      )
        this.errors.emit("did-error", error);
      throw error;
    };
    let result;
    try {
      result = this.adapter[method](...args);
    } catch (error) {
      result = Promise.reject(error);
    }
    if (typeof result?.then !== "function") return result;
    const pending = Promise.resolve(result).catch(report);
    // Some callers intentionally dispatch without awaiting. The error event is
    // still delivered, while callers that await retain the original rejection.
    pending.catch(() => {});
    return pending;
  }

  _normalize(result) {
    if (typeof result?.then !== "function") return result || { found: false, wrapped: null };
    const pending = Promise.resolve(result).then(
      (value) => value || { found: false, wrapped: null },
    );
    pending.catch(() => {});
    return pending;
  }

  replaceCurrentMatch(replaceText, direction) {
    if (this.adapter.canReplace && this.adapter.replaceCurrentMatch) {
      return this._invoke("replaceCurrentMatch", replaceText, direction);
    }
  }

  replaceAll(replaceText) {
    if (this.adapter.canReplace && this.adapter.replaceAll) {
      return this._invoke("replaceAll", replaceText);
    }
  }

  getSelectedText(options) {
    return getSelectionText(this.adapter, options);
  }

  getWordUnderCursor() {
    return getWordText(this.adapter);
  }

  getWrapIconHost() {
    return this.adapter.getWrapIconHost ? this.adapter.getWrapIconHost() : null;
  }
}

module.exports = { EditorSearchTarget, AdapterSearchTarget };
