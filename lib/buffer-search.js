const { Emitter, CompositeDisposable } = require("lumine");
const FindOptions = require("./find-options");
const escapeHelper = require("./escape-helper");
const Util = require("./util");

const MAX_MARKERS = 2000;
const LIVE_MARKERS = 128;
const RECENT_QUERIES = 4;
const ASYNC_SEARCH_UNITS = 128 * 1024;
const VIEWPORT_MARGIN = 12;
const REPLAY_RESERVE = 8192;
// Keep only the latest replay for an immutable session. No worker match,
// capture or snapshot is held by the values.
const replayWindows = new WeakMap();

// For an ordinary single-line literal, a line boundary is also a safe
// restart point for non-overlapping matching. Start there even on wrapped
// lines ("aa" in "aaaaa"). Use the regular asynchronous path for larger
// windows, dense rows, arbitrary expressions or selection boundaries.
function liveViewportHits(options, sessions, first, start, end) {
  const { findPattern, useRegex, inCurrentSelection } = options;
  const from = start - first.column;
  if (
    useRegex ||
    inCurrentSelection ||
    sessions.length !== 1 ||
    findPattern.length > 1024 ||
    /[\r\n\u2028\u2029]/.test(findPattern) ||
    end - from > 32768
  )
    return;
  const hits = new Map();
  let inspected = 0;
  for (const match of sessions[0].scan(from)) {
    if (!match || match.start > end) break;
    if (++inspected > 256) return;
    if (match.end >= start) hits.set(match.start, match.end);
  }
  return hits;
}

// Don't convert a dense query's first 2,000 offsets to buffer positions
// just to throw them away when we switch to viewport decorations.
function collectMarkerRanges(sessions) {
  const offsets = [];
  for (const search of sessions) {
    for (const match of search.scan()) {
      if (!match) continue;
      if (offsets.length === MAX_MARKERS) return null;
      offsets.push({ start: match.start, end: match.end });
    }
  }
  // Every scope belongs to the same immutable buffer snapshot.
  return offsets.map((match) => sessions[0].range(match));
}

// Keep the full set of bounded matches for commands and overview maps, but
// turn only the current screen and its reserve into live editor decorations.
// Both endpoints count, including a multiline match crossing the top edge.
function rangeBoundary(ranges, point, edge, afterEqual = false) {
  let low = 0,
    high = ranges.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    const position = ranges[middle][edge];
    const order = position.row - point.row || position.column - point.column;
    if (order < 0 || (afterEqual && order === 0)) low = middle + 1;
    else high = middle;
  }
  return low;
}

function indexedHits(ranges, snapshot, start, end) {
  const low = rangeBoundary(ranges, snapshot.positionAt(start), "end");
  const hits = new Map();
  for (let i = low; i < ranges.length; i++) {
    const range = ranges[i];
    const offset = snapshot.offsetAt(range.start);
    if (offset > end) break;
    hits.set(offset, snapshot.offsetAt(range.end));
  }
  return hits;
}

// A full range list, a Core offset index and a bounded prefix all describe
// the same snapshot. Never treat a partial window as a complete answer.
function knownViewport(viewport, sessions, ranges, complete) {
  const { snapshot, start, end } = viewport;
  if (complete || (ranges?.length && snapshot.offsetAt(ranges.at(-1).start) > end))
    return indexedHits(ranges, snapshot, start, end);
  if (sessions.length !== 1) return;
  const hits = sessions[0].indexedMatches?.(start, end, MAX_MARKERS);
  if (hits && hits.size < MAX_MARKERS) return hits;
  const replay = replayWindows.get(sessions[0]);
  if (!replay || start < replay.start || end > replay.end) return;
  const visible = new Map();
  for (const [from, to] of replay.offsets) {
    if (from > end) break;
    if (to >= start) visible.set(from, to);
  }
  return visible;
}

// A completed regex scan has exact restart offsets at window boundaries
// and every 1,024 matches. Replay from strictly before the viewport so a
// match spanning the first row is included. This also preserves the global
// non-overlap phase without a separate worker just to find the first hit.
function replayStart(session, start) {
  const { checkpoints } = session;
  if (
    !session.complete ||
    session.count <= MAX_MARKERS ||
    session.width !== null ||
    !checkpoints?.length
  )
    return;
  let low = 0,
    high = checkpoints.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (checkpoints[mid].offset < start) low = mid + 1;
    else high = mid;
  }
  return low ? checkpoints[low - 1].offset : session.start;
}

// Search ranges are sorted and disjoint. A result cannot cross the bounds of
// its own session, so sessions wholly before the query can be skipped.
function sessionAt(sessions, offset, backwards = false) {
  let low = 0,
    high = sessions.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const session = sessions[mid];
    if (backwards ? session.start <= offset : session.end < offset) low = mid + 1;
    else high = mid;
  }
  return backwards ? low - 1 : low;
}

// A layer belongs to the editor across tab switches and window transfers.
// The display layer keeps it alive even after the package is unloaded.
// Release closed editors immediately and retire all remaining layers when
// their owning search runtime stops.
class ResultLayers extends Map {
  forEditor(editor) {
    let layer = this.get(editor);
    if (!layer && !this.disposed) {
      layer = editor.addMarkerLayer({ maintainHistory: false });
      this.set(editor, layer);
      layer.onDidDestroy(() => this.delete(editor));
    }
    return layer;
  }

  destroy() {
    this.disposed = true;
    const errors = [];
    for (const layer of this.values()) {
      try {
        layer.destroy();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, "Failed to release search layers");
  }
}

module.exports = class BufferSearch {
  constructor(findOptions, resultLayers) {
    this.findOptions = findOptions;
    this.resultLayers = resultLayers ?? new ResultLayers();
    this.ownsResultLayers = !resultLayers;
    this.emitter = new Emitter();
    this.subscriptions = null;
    this.markers = [];
    this.editor = null;
    this.searchGeneration = 0;
    this.selectionGeneration = 0;
    this.searchPromise = Promise.resolve();
    this.recentRanges = new Map();
  }

  onDidUpdate(callback) {
    return this.emitter.on("did-update", callback);
  }

  onDidError(callback) {
    return this.emitter.on("did-error", callback);
  }

  onDidChangeCurrentResult(callback) {
    return this.emitter.on("did-change-current-result", callback);
  }

  setEditor(editor) {
    if (editor === this.editor) return;
    this.cancelSearch();
    this.clearSearchScope();
    this.resultsLayerDecoration?.destroy();
    this.resultsLayerDecoration = null;
    this.clearMarkers();
    this.editor = editor;
    this.selectionRevision = editor?.getBuffer().getTextRevision();
    if (this.subscriptions) this.subscriptions.dispose();
    if (this.editor) {
      this.subscriptions = new CompositeDisposable();
      this.subscriptions.add(
        this.editor.getBuffer().onDidChangeText(() => {
          this.recentRanges.clear();
          this.selectionRevision = this.editor.getBuffer().getTextRevision();
          if (
            this.resultSelections &&
            !this.scopeSelectionDirty &&
            !this.editor.hasSelectedBufferRanges(this.resultSelections)
          )
            this.resultSelections = this.editor.getSelectedBufferRanges();
          // An earlier edit observer can already have searched this revision.
          // Cancelling it here would leave no work for the debounced event.
          if (
            !this.asyncSearch ||
            this.searchedRevision === this.selectionRevision ||
            this.replacement?.committedRevision === this.selectionRevision
          )
            return;
          const keepVisible = this.indexedRanges != null;
          this.cancelSearch();
          this.pending = true;
          this.totalCount = 0;
          if (!keepVisible) this.clearMarkers();
          this.emitUpdate();
        }),
      );
      const element = editor.getElement();
      this.subscriptions.add(
        element.onDidChangeScrollTop(() => this.scheduleViewport("scroll")),
        element.onDidChangeScrollGeometry(() => this.scheduleViewport()),
        element.onDidChangeVisibility((visible) =>
          visible ? this.scheduleViewport("show") : this.cancelViewport(),
        ),
        element.onDidDetach(() => this.cancelViewport()),
      );
      this.subscriptions.add(this.editor.onDidStopChanging(this.bufferStoppedChanging.bind(this)));
      this.subscriptions.add(
        this.editor.onDidAddSelection(this.setCurrentMarkerFromSelection.bind(this)),
      );
      this.subscriptions.add(
        this.editor.onDidChangeSelectionBufferRange(this.setCurrentMarkerFromSelection.bind(this)),
      );
    }
    // Tab activation can precede the editor's visibility notification.
    // Build the bounded index now and project it when the tab has geometry.
    this.recreateMarkers({ live: true });
  }

  getEditor() {
    return this.editor;
  }

  setFindOptions(newParams) {
    return this.findOptions.set(newParams);
  }

  getFindOptions() {
    return this.findOptions;
  }

  // Opening Project Find also activates this model. Don't attach a marker
  // layer to every subsequently visited tab until a match or consumer needs it.
  get resultsMarkerLayer() {
    return this.editor ? this.resultsMarkerLayerForTextEditor(this.editor) : null;
  }

  resultsMarkerLayerForTextEditor(editor) {
    if (!editor.isDestroyed()) return this.resultLayers?.forEditor(editor);
  }

  patternMatchesEmptyString(findPattern) {
    const findOptions = new FindOptions(this.findOptions.serialize());
    findOptions.set({ findPattern });
    try {
      return findOptions.getFindPatternRegex().test("");
    } catch (e) {
      this.emitter.emit("did-error", e);
      return false;
    }
  }

  search(findPattern, otherOptions, { live = false } = {}) {
    this.cancelDraft();
    let options = { findPattern };
    Object.assign(options, otherOptions);

    this.findOptions.set(options);
    const scopeChanged = this.updateSearchScope();
    if (
      !this.editor ||
      this.searchedRevision !== this.editor.getBuffer().getTextRevision() ||
      (this.asyncSearch && this.searchController?.signal.aborted) ||
      this.searchedQuery !== this.findOptions.queryRevision ||
      scopeChanged
    ) {
      return this.recreateMarkers({ live });
    }
    return this.searchPromise;
  }

  get replacing() {
    return this.replacement != null;
  }

  replacementEditor(replacePattern) {
    const editor = this.editor;
    if (!editor || editor.isReadOnly() || this.replacing) return;

    const generation = this.searchGeneration;
    const buffer = editor.getBuffer();
    this.findOptions.set({ replacePattern });
    // Updating the shared field can synchronously switch the active editor,
    // start a different search, or change the text or the query.
    if (
      generation !== this.searchGeneration ||
      editor.isDestroyed() ||
      editor.isReadOnly() ||
      this.searchedRevision !== buffer.getTextRevision() ||
      this.searchedQuery !== this.findOptions.queryRevision
    )
      return;
    return editor;
  }

  replace(markers, replacePattern) {
    if (!markers?.length) return false;
    const editor = this.replacementEditor(replacePattern);
    if (!editor) return false;
    const generation = this.searchGeneration;
    const buffer = editor.getBuffer();
    const revision = this.searchedRevision;

    const preserveCase = lumine.config.get("search-panel.preserveCaseOnReplace");
    const findRegex = this.findOptions.useRegex && this.getFindPatternRegex();
    if (this.findOptions.useRegex && !findRegex) return false;
    if (findRegex) replacePattern = escapeHelper.unescapeEscapeSequence(replacePattern);
    const edits = markers.map((marker) => {
      const range = marker.getBufferRange();
      let text = replacePattern;
      if (preserveCase || findRegex) {
        const original = editor.getTextInBufferRange(range);
        if (findRegex) text = original.replace(findRegex, text);
        if (preserveCase) text = Util.preserveCase(text, original);
      }
      return { range, text };
    });

    // Search results are disjoint, including across selection scopes. Let
    // the buffer plan multiline edits against the original rows and publish
    // one display change. Its scalar fallback also handles CRLF boundaries.
    const all = markers.length === this.markers.length;
    editor.batchDecorations(() => {
      try {
        editor.transact(() =>
          buffer.setTextInIndependentRanges(edits, {
            expectedRevision: revision,
            normalizeLineEndings: /[\r\n]/.test(replacePattern),
          }),
        );
      } finally {
        // Even a throwing observer can run after a committed edit. Search
        // for surviving or newly joined matches before publishing a count.
        if (generation === this.searchGeneration && revision !== buffer.getTextRevision())
          this.recreateMarkers({ retain: !all });
      }
    });
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.recentRanges.clear();
    const layers = this.resultLayers;
    this.cancelSearch();
    this.clearSearchScope();
    this.subscriptions?.dispose();
    this.subscriptions = null;
    this.resultsLayerDecoration?.destroy();
    this.resultsLayerDecoration = null;
    // Destroying a layer can send one final update. Its subscribers must
    // still be able to read that layer until destruction completes.
    try {
      if (this.ownsResultLayers) {
        this.markers = [];
        layers.destroy();
      } else {
        this.clearMarkers();
      }
    } finally {
      this.resultLayers = null;
      this.editor = null;
      this.emitter.dispose();
    }
  }

  /*
  Section: Private
  */

  clearMarkers() {
    this.markers = [];
    const layer = this.resultLayers?.get(this.editor);
    if (layer?.getMarkerCount()) layer.clear();
  }

  cancelSearch({ keepHighlight = false } = {}) {
    this.cancelDraft();
    this.searchGeneration++;
    // Release ownership immediately. A cancelled plan may still be awaiting
    // a worker while another tab starts a replacement.
    this.replacement = null;
    this.searchController?.abort();
    this.cancelViewport();
    this.viewportMarkers = null;
    this.indexedRanges = null;
    this.previewRanges = null;
    this.countsBeforeSession = [];
    this.pending = false;
    this.currentResult = null;
    if (!keepHighlight) {
      if (this.currentResultMarker && !this.currentResultMarker.isDestroyed())
        this.resultsLayerDecoration.setPropertiesForMarker(this.currentResultMarker, null);
      this.currentResultMarker = null;
    }
    this.sessions = [];
    this.navigationPromise = Promise.resolve();
  }

  emitUpdate(presentationOnly = false) {
    this.presentationOnlyUpdate = presentationOnly;
    try {
      this.emitter.emit("did-update", this.markers.slice());
    } finally {
      this.presentationOnlyUpdate = false;
    }
  }

  getResultCount() {
    return this.asyncSearch ? (this.totalCount ?? 0) : this.markers.length;
  }

  getOverviewRanges() {
    return this.indexedRanges;
  }

  indexedResult(point, backwards, inclusive) {
    const ranges = this.indexedRanges;
    const index = backwards
      ? rangeBoundary(ranges, point, "end", inclusive) - 1
      : rangeBoundary(ranges, point, "start", !inclusive);
    const range = ranges[index];
    if (!range) return;
    const snapshot = this.editor.getBuffer().getTextSnapshot();
    return {
      range,
      index,
      sessionIndex: 0,
      start: snapshot.offsetAt(range.start),
      end: snapshot.offsetAt(range.end),
    };
  }

  getCurrentResultIndex() {
    if (!this.asyncSearch) return this.markers.indexOf(this.currentResultMarker);
    if (!this.currentResult || this.pending || this.currentResult.index < 0) return -1;
    return this.countsBeforeSession[this.currentResult.sessionIndex] + this.currentResult.index;
  }

  getSearchRanges() {
    const ranges = this.findOptions.inCurrentSelection
      ? (this.scopeLayer?.getMarkers() ?? []).map((marker) => marker.getBufferRange())
      : [];
    if (!ranges.length) return [this.editor.getBuffer().getRange()];
    if (ranges.length === 1) return ranges;
    ranges.sort((a, b) => a.start.compare(b.start));
    const merged = [];
    for (const range of ranges) {
      const last = merged.at(-1);
      if (last && last.end.compare(range.start) >= 0) merged[merged.length - 1] = last.union(range);
      else merged.push(range);
    }
    return merged;
  }

  clearSearchScope() {
    this.scopeLayer?.destroy();
    this.scopeLayer = null;
    this.scopeEnabled = false;
    this.scopeSelectionDirty = false;
    this.resultSelections = null;
  }

  updateSearchScope() {
    const enabled = Boolean(this.editor && this.findOptions.inCurrentSelection);
    if (!enabled) {
      const changed = this.scopeEnabled;
      this.clearSearchScope();
      return changed;
    }
    if (this.scopeEnabled && !this.scopeSelectionDirty) return false;
    this.scopeSelectionDirty = false;
    // Copy and other commands can temporarily expand then restore a result
    // selection. Its final position still expresses the same navigation.
    if (this.resultSelections && this.editor.hasSelectedBufferRanges(this.resultSelections))
      return false;
    const ranges = this.editor.hasNonEmptySelection() ? this.editor.getSelectedBufferRanges() : [];
    if (!this.scopeEnabled || ranges.length) {
      // A new user scope has its own history identity. Undoing an earlier
      // edit must move these ranges, not resurrect the previous scope.
      this.scopeLayer?.destroy();
      this.scopeLayer = this.editor.addMarkerLayer({ maintainHistory: true });
      for (const range of ranges) {
        if (!range.isEmpty()) this.scopeLayer.markBufferRange(range, { invalidate: "never" });
      }
      this.resultSelections = null;
    }
    this.scopeEnabled = true;
    return true;
  }

  withResultSelection(callback) {
    this.resultSelectionDepth = (this.resultSelectionDepth ?? 0) + 1;
    try {
      return callback();
    } finally {
      this.resultSelectionDepth--;
      if (!this.resultSelectionDepth && this.scopeEnabled)
        this.resultSelections = this.editor.getSelectedBufferRanges();
    }
  }

  cancelDraft() {
    const draft = this.draftController;
    this.draftController = null;
    draft?.abort();
  }

  // One bounded history across tabs and drafts. A closed document must not
  // stay alive for Backspace, even if its ID is reused during restoration.
  rememberRanges(regex, ranges) {
    if (this.findOptions.inCurrentSelection || regex.source.length > 1024) return;
    const buffer = this.editor.getBuffer();
    const key = buffer.getId() + ":" + regex;
    this.recentRanges.delete(key);
    this.recentRanges.set(key, {
      buffer: new WeakRef(buffer),
      revision: this.searchedRevision,
      ranges,
    });
    if (this.recentRanges.size > RECENT_QUERIES)
      this.recentRanges.delete(this.recentRanges.keys().next().value);
  }

  previousRanges(regex, revision) {
    if (this.findOptions.inCurrentSelection || regex.source.length > 1024) return;
    const buffer = this.editor.getBuffer();
    const previous = this.recentRanges.get(buffer.getId() + ":" + regex);
    if (previous && previous.revision === revision && previous.buffer.deref() === buffer)
      return previous.ranges;
  }

  // Keep the committed query usable while Core evaluates a draft. The
  // worker returns a bounded prefix with the count, so a typical viewport
  // needs neither a second search nor an empty frame between expressions.
  async previewRegex(findPattern, regex) {
    this.cancelDraft();
    const editor = this.editor;
    if (!editor || editor.isDestroyed()) return;
    const buffer = editor.getBuffer();
    const revision = buffer.getTextRevision();
    const query = this.findOptions.queryRevision;
    if (
      this.findOptions.findPattern === findPattern &&
      this.searchedRevision === revision &&
      this.searchedQuery === query &&
      !this.error
    )
      return this.searchPromise;
    // Enter, a document edit or a tab change may supersede this worker.
    // Never replay the same potentially expensive expression synchronously.
    this.workerPattern = findPattern;
    const controller = (this.draftController = new AbortController());
    const { signal } = controller;
    const current = () =>
      !signal.aborted &&
      this.editor === editor &&
      !editor.isDestroyed() &&
      revision === buffer.getTextRevision();

    let session, result, initial, failure;
    try {
      const ranges = this.previousRanges(regex, revision);
      if (!ranges) session = buffer.createSearch(regex, { signal });
      result = ranges
        ? { count: ranges.length, ranges }
        : await session.collect({ limit: MAX_MARKERS, indexMatches: true });
      if (!current()) return;
      while (result.count > result.ranges.length && editor.getElement().isVisible()) {
        const viewport = this.readViewport();
        if (!viewport) break;
        const hits =
          knownViewport(viewport, [session], result.ranges, false) ??
          (await this.seekViewport(viewport, signal, [session]));
        if (!current()) return;
        // A deep seek can outlive a scroll. Keep the old layer until the
        // current screen is covered by the new query's row reserve.
        const [top, bottom] = editor.getVisibleRowRange();
        if (top < viewport.top - VIEWPORT_MARGIN || bottom > viewport.bottom + VIEWPORT_MARGIN)
          continue;
        initial = { viewport, hits };
        break;
      }
    } catch (error) {
      if (!current() || error.name === "AbortError" || error.code === "ERR_STALE_SEARCH") return;
      failure = error;
    } finally {
      if (this.draftController === controller) this.draftController = null;
    }

    if (!current() || query !== this.findOptions.queryRevision) return;
    const previous = this.searchedRevision === revision ? this.viewportMarkers : null;
    this.cancelSearch();
    const generation = this.searchGeneration;
    const expected = query + Number(this.findOptions.findPattern !== findPattern);
    this.findOptions.set({ findPattern });
    if (
      !current() ||
      generation !== this.searchGeneration ||
      this.findOptions.queryRevision !== expected
    )
      return;
    this.updateSearchScope();
    this.searchedRevision = revision;
    this.searchedQuery = this.findOptions.queryRevision;
    this.searchController = controller;
    this.searchPromise = Promise.resolve();
    this.asyncSearch = false;
    this.error = null;
    if (failure) return this.handleAsyncError(failure, generation);
    if (result.count === result.ranges.length) this.rememberRanges(regex, result.ranges);
    if (result.count > LIVE_MARKERS)
      return this.publishIndexed(
        session ? [session] : [],
        result.ranges,
        result.count,
        initial,
        previous,
      );
    this.publishRanges(result.ranges, false);
  }

  recreateMarkers({ retain = false, live = false } = {}) {
    this.updateSearchScope();
    const revision = this.editor?.getBuffer().getTextRevision();
    const previous = live && this.searchedRevision === revision ? this.viewportMarkers : null;
    this.searchedRevision = revision;
    this.searchedQuery = this.findOptions.queryRevision;
    this.cancelSearch();
    const generation = this.searchGeneration;
    this.totalCount = 0;
    this.error = null;
    this.asyncSearch = false;
    this.searchPromise = Promise.resolve();
    if (!this.editor || !this.findOptions.findPattern) {
      this.recentRanges.clear();
      this.clearMarkers();
      this.emitUpdate();
      return this.searchPromise;
    }
    const buffer = this.editor.getBuffer();
    const controller = (this.searchController = new AbortController());
    let sessions, ranges, regex;
    try {
      regex = this.findOptions.getFindPatternRegex(buffer.hasAstral?.());
      ranges = live ? this.previousRanges(regex, this.searchedRevision) : undefined;
      if (ranges) sessions = [];
      else {
        sessions = this.getSearchRanges().map((range) =>
          buffer.createSearch(regex, { range, signal: controller.signal }),
        );
        const { useRegex, findPattern } = this.findOptions;
        ranges =
          (useRegex && this.workerPattern === findPattern) ||
          buffer.getTextSnapshot().length >= ASYNC_SEARCH_UNITS
            ? null
            : collectMarkerRanges(sessions);
      }
    } catch (error) {
      if (generation !== this.searchGeneration) return this.searchPromise;
      this.clearMarkers();
      if (generation !== this.searchGeneration) return this.searchPromise;
      this.error = error;
      this.emitter.emit("did-error", error);
      return this.searchPromise;
    }
    if (generation !== this.searchGeneration) return this.searchPromise;
    if (ranges === null) return this.startAsyncSearch(sessions, controller, live, previous);
    // A visible explicit search often seeds the next keystroke. Avoid
    // mounting thousands of highlights only to retire them on that frame.
    // A detached synchronous consumer has no viewport to project into.
    if (
      ranges.length > LIVE_MARKERS &&
      sessions.length <= 1 &&
      (live || this.editor.getElement().isVisible())
    ) {
      this.rememberRanges(regex, ranges);
      return this.publishIndexed(sessions, ranges, ranges.length, null, previous);
    }
    return this.publishRanges(ranges, retain);
  }

  publishRanges(ranges, retain) {
    const generation = this.searchGeneration;
    // A layer emits synchronously for each individual marker. Observers should
    // see only the final result, including when a query replaces another one.
    this.editor.batchDecorations(() => {
      if (!retain) this.clearMarkers();
      this.reconcileMarkers(ranges);
    });
    if (generation !== this.searchGeneration) return this.searchPromise;
    this.emitUpdate();
    if (retain && generation === this.searchGeneration) this.setCurrentMarkerFromSelection();
    return this.searchPromise;
  }

  publishIndexed(sessions, ranges, count, initial, previous) {
    this.asyncSearch = true;
    this.pending = false;
    this.sessions = sessions;
    this.countsBeforeSession = [0];
    this.indexedRanges = ranges.length === count ? ranges : null;
    this.previewRanges = this.indexedRanges ? null : ranges;
    this.totalCount = count;
    const generation = this.searchGeneration;
    this.editor.batchDecorations(() => {
      const visible = this.editor.getElement().isVisible();
      if (!initial && visible && this.indexedRanges) {
        const viewport = this.readViewport();
        if (viewport) {
          const { snapshot, start, end } = viewport;
          initial = { viewport, hits: indexedHits(ranges, snapshot, start, end) };
        }
      }
      if (initial && visible) {
        const { viewport, hits } = initial;
        if (!previous) this.clearMarkers();
        this.viewportRows = viewport.limited
          ? null
          : { top: viewport.top, bottom: viewport.bottom };
        this.publishViewport(viewport.snapshot, hits, previous);
        if (generation !== this.searchGeneration) return;
        const [top, bottom] = this.editor.getVisibleRowRange();
        if (top !== viewport.top || bottom !== viewport.bottom) this.scheduleViewport();
      } else {
        this.clearMarkers();
        this.scheduleViewport("input");
      }
    });
    if (generation === this.searchGeneration) this.emitUpdate();
    return this.searchPromise;
  }

  startAsyncSearch(sessions, controller, live, previous) {
    this.asyncSearch = true;
    this.pending = true;
    this.sessions = sessions;
    const generation = this.searchGeneration;
    // A listener can start another query synchronously. Publish the pending
    // promise first, and never let this query consume the replacement's sessions.
    this.searchPromise = Promise.resolve().then(() => {
      if (!controller.signal.aborted) return this.collectSessions(sessions, generation);
    });
    this.editor.batchDecorations(() => {
      if (previous && this.editor.getElement().isVisible()) {
        void this.refreshViewport("input", previous);
        return;
      }
      this.clearMarkers();
      this.scheduleViewport(live ? "input" : "show");
    });
    if (generation === this.searchGeneration) this.emitUpdate();
    return this.searchPromise;
  }

  async collectSessions(sessions, generation) {
    try {
      let completed = 0;
      let nextUpdate = 0;
      for (const session of sessions) {
        this.countsBeforeSession.push(completed);
        await session.collect({
          limit: 0,
          indexMatches: sessions.length === 1,
          onProgress: ({ count }) => {
            if (generation !== this.searchGeneration) return;
            const total = completed + count;
            // A live viewport may already have proved a larger lower bound.
            if (total <= this.totalCount) return;
            this.totalCount = total;
            // Each scope reports its first and final count. Keep one progress
            // cadence across scopes instead of repainting for each selection.
            const now = performance.now();
            if (now >= nextUpdate) {
              nextUpdate = now + 50;
              this.emitUpdate();
            }
          },
        });
        if (generation !== this.searchGeneration) return;
        completed += session.count;
      }
      this.totalCount = completed;
      this.pending = false;
      const current = this.currentResult;
      if (current && current.index < 0) {
        const resolved = await sessions[current.sessionIndex].findNear(current.start, {
          inclusive: true,
          allowLocal: false,
        });
        if (generation !== this.searchGeneration) return;
        if (this.currentResult === current && resolved?.start === current.start)
          this.currentResult = { ...resolved, sessionIndex: current.sessionIndex };
      }
      this.emitUpdate();
    } catch (error) {
      this.handleAsyncError(error, generation);
    }
  }

  handleAsyncError(error, generation = this.searchGeneration) {
    if (
      generation !== this.searchGeneration ||
      error.name === "AbortError" ||
      error.code === "ERR_STALE_SEARCH"
    )
      return;
    this.pending = false;
    this.error = error;
    this.searchController?.abort();
    this.cancelViewport();
    this.viewportMarkers = null;
    this.indexedRanges = null;
    this.previewRanges = null;
    this.totalCount = 0;
    this.clearMarkers();
    this.emitUpdate();
    this.emitter.emit("did-error", error);
  }

  cancelViewport() {
    const frame = this.viewportFrame;
    if (frame) frame.window.cancelAnimationFrame(frame.id);
    this.viewportFrame = null;
    this.viewportRows = null;
    this.viewportDirty = false;
    this.viewportController?.abort();
    this.viewportController = null;
  }

  // Debouncing until scrolling stops leaves all new lines unhighlighted.
  // Let an in-flight lookup finish and keep only the latest requested view.
  scheduleViewport(reason = "geometry") {
    if (!this.asyncSearch || !this.hasSearchSource()) return;
    if (reason !== "scroll") this.viewportRows = null;
    if (this.viewportController) {
      this.viewportDirty = true;
      return;
    }
    if (this.viewportFrame && reason !== "show") return;
    const element = this.editor.getElement();
    if (!element.isVisible()) return;
    // Both seeking and iterating yield to the renderer. Start them now so
    // a newly activated tab can present highlights in its first frame.
    if (reason === "show" || reason === "input") return void this.refreshViewport(reason);
    const frame = (this.viewportFrame = { window: element.ownerDocument.defaultView });
    frame.id = frame.window.requestAnimationFrame(() => {
      if (frame !== this.viewportFrame) return;
      this.viewportFrame = null;
      if (!element.isVisible()) return;
      // Refill before reaching the edge of the reserve. Geometry changes
      // and navigation invalidate the reserve even at the same scrollTop.
      if (this.viewportRows) {
        const [top, bottom] = this.editor.getVisibleRowRange();
        if (
          top >= this.viewportRows.top - VIEWPORT_MARGIN / 2 &&
          bottom <= this.viewportRows.bottom + VIEWPORT_MARGIN / 2
        )
          return;
      }
      void this.refreshViewport(reason);
    });
  }

  async viewportHits(start, end, signal, sessions = this.sessions) {
    const hits = new Map();
    for (let i = sessionAt(sessions, start); i < sessions.length; i++) {
      const session = sessions[i];
      if (session.start > end || hits.size >= MAX_MARKERS) break;
      const task = session.withSignal(signal);
      let resume = replayStart(task, start);
      // Outside the compact index, keep the matches we already cross on
      // the way from a checkpoint. Look a bounded distance ahead as well
      // so small scrolls and reversals do not need a fresh worker.
      let replay =
        resume != null && sessions.length === 1
          ? {
              start: resume === session.start ? resume : resume + 1,
              end: Math.min(session.end, end + REPLAY_RESERVE),
              offsets: new Map(),
            }
          : null;
      if (resume == null) {
        const match = await task.findNear(start, { inclusive: true, intersecting: true });
        if (signal.aborted) return;
        if (!match || match.start > end) continue;
        resume = match.start;
      }
      for await (const result of task.matches(resume)) {
        if (signal.aborted) return;
        if (result.start > (replay?.end ?? end)) break;
        if (replay) {
          if (replay.offsets.size === MAX_MARKERS) {
            if (result.start > end) {
              replay.end = result.start - 1;
              break;
            }
            replay = null;
          } else replay.offsets.set(result.start, result.end);
        }
        if (result.start > end || result.end < start) continue;
        hits.set(result.start, result.end);
        if (hits.size >= MAX_MARKERS) {
          replay = null;
          break;
        }
      }
      if (replay && !signal.aborted) replayWindows.set(session, replay);
    }
    return hits;
  }

  readViewport() {
    const editor = this.editor;
    const [top, bottom] = editor.getVisibleRowRange();
    if (!Number.isFinite(top) || !Number.isFinite(bottom)) return;
    const first = editor.bufferPositionForScreenPosition([Math.max(0, top - VIEWPORT_MARGIN), 0]);
    const last = editor.bufferPositionForScreenPosition([bottom + VIEWPORT_MARGIN + 1, 0]);
    const snapshot = editor.getBuffer().getTextSnapshot();
    return {
      top,
      bottom,
      first,
      snapshot,
      start: snapshot.offsetAt(first),
      end: snapshot.offsetAt(last),
    };
  }

  async seekViewport(viewport, signal, sessions = this.sessions) {
    const { snapshot, start, end, top } = viewport;
    const hits = await this.viewportHits(start, end, signal, sessions);
    if (signal.aborted || hits.size < MAX_MARKERS) return hits;
    // A dense row above the viewport can exhaust the marker budget.
    // Give visible rows priority and avoid reusing a truncated reserve.
    viewport.limited = true;
    const visibleStart = snapshot.offsetAt(this.editor.bufferPositionForScreenPosition([top, 0]));
    if (hits.values().next().value < visibleStart)
      return this.viewportHits(visibleStart, end, signal, sessions);
    return hits;
  }

  hasSearchSource() {
    return (this.indexedRanges || this.sessions?.length) && !this.searchController?.signal.aborted;
  }

  async refreshViewport(reason = "geometry", previous) {
    if (!this.editor || this.editor.isDestroyed() || !this.asyncSearch || !this.hasSearchSource())
      return;
    this.cancelViewport();
    const controller = (this.viewportController = new AbortController());
    const generation = this.searchGeneration;
    try {
      const editor = this.editor;
      const viewport = this.readViewport();
      if (!viewport) {
        if (previous) this.clearMarkers();
        return;
      }
      const { top, bottom, first, snapshot, start, end } = viewport;
      this.viewportRows = { top, bottom };
      // When the whole visible slice fits, paint it in the same update as
      // the new draft. The total is still computed by the cancellable scan.
      const known = knownViewport(
        viewport,
        this.sessions,
        this.indexedRanges ?? this.previewRanges,
        !!this.indexedRanges,
      );
      const immediate =
        known ??
        ((reason === "input" || reason === "scroll") &&
          this.searchedQuery === this.findOptions.queryRevision &&
          liveViewportHits(this.findOptions, this.sessions, first, start, end));
      if (immediate && !known && this.pending)
        this.totalCount = Math.max(this.totalCount, immediate.size);
      if (previous && !immediate) this.clearMarkers();
      const hits = immediate || (await this.seekViewport(viewport, controller.signal));
      if (controller.signal.aborted || generation !== this.searchGeneration) return;
      if (viewport.limited) this.viewportRows = null;
      if (this.viewportDirty) {
        const [currentTop, currentBottom] = editor.getVisibleRowRange();
        if (currentTop > bottom + VIEWPORT_MARGIN || currentBottom < top - VIEWPORT_MARGIN) return;
      }
      if (this.currentResult) hits.set(this.currentResult.start, this.currentResult.end);
      const changed = editor.batchDecorations(() =>
        this.publishViewport(snapshot, hits, immediate ? previous : undefined),
      );
      if (changed && !(reason === "input" && immediate) && generation === this.searchGeneration)
        this.emitUpdate(true);
    } catch (error) {
      if (!controller.signal.aborted) this.handleAsyncError(error, generation);
    } finally {
      if (this.viewportController === controller) {
        this.viewportController = null;
        if (this.viewportDirty) this.scheduleViewport("scroll");
      }
    }
  }

  // Offsets name the same match for the lifetime of a query and its snapshot.
  // Retain overlapping markers so scrolling a row changes only the two edges.
  publishViewport(snapshot, hits, priorQuery) {
    const previous = priorQuery ?? this.viewportMarkers;
    const generation = this.searchGeneration;
    const next = new Map();
    const markers = [];
    for (const [start, end] of hits) {
      let marker = previous?.get(start);
      if (!marker || marker.isDestroyed())
        marker = this.createMarker({
          start: snapshot.positionAt(start),
          end: snapshot.positionAt(end),
        });
      else if (priorQuery) {
        // Same immutable revision and start, possibly a different suffix.
        // Preserve the decoration and its DOM node across typed extensions.
        marker.setHeadBufferPosition(snapshot.positionAt(end));
      }
      if (generation !== this.searchGeneration) return;
      next.set(start, marker);
      markers.push(marker);
    }
    if (previous) {
      for (const [start, marker] of previous) {
        if (next.has(start)) continue;
        if (this.currentResultMarker === marker) this.currentResultMarker = null;
        marker.destroy();
        if (generation !== this.searchGeneration) return;
      }
    }
    if (
      !priorQuery &&
      markers.length === this.markers.length &&
      markers.every((marker, i) => marker === this.markers[i])
    )
      return;
    this.viewportMarkers = next;
    this.markers = markers;
    this.setCurrentMarkerFromSelection();
    return true;
  }

  selectMatch(direction, options) {
    const generation = this.searchGeneration;
    const selection = this.selectionGeneration;
    const navigation = (this.navigationPromise ?? Promise.resolve()).then(() =>
      generation === this.searchGeneration && selection === this.selectionGeneration
        ? this.performSelectMatch(direction, options)
        : { found: false, wrapped: null },
    );
    this.navigationPromise = navigation;
    return navigation;
  }

  navigationAnchor(backwards, live = false) {
    const selection = this.editor.getLastSelection();
    const range = selection.getBufferRange();
    const reversed = selection.isReversed();
    // At the outer edge of a nonempty selection a neighbouring match can
    // start or end exactly at the anchor. A point match must still advance.
    return {
      point: live ? range.start : reversed ? range.end : range.start,
      adjacent: !range.isEmpty() && reversed !== backwards,
    };
  }

  async performSelectMatch(
    direction,
    { mode = "zone", inclusive = false, live = false, isCurrent } = {},
  ) {
    if (!this.editor || !this.hasSearchSource()) return { found: false, wrapped: null };
    const generation = this.searchGeneration;
    const editor = this.editor;
    const selection = this.selectionGeneration;
    const current = () =>
      generation === this.searchGeneration &&
      selection === this.selectionGeneration &&
      !editor.isDestroyed() &&
      (!isCurrent || isCurrent());
    const backwards = direction === "previous";
    const { point, adjacent } = this.navigationAnchor(backwards, live);
    const offset = editor.getBuffer().characterIndexForPosition(point);
    const sessions = this.sessions;
    const step = backwards ? -1 : 1;
    const seek = async (wrapped) => {
      if (this.indexedRanges) {
        const anchor = wrapped
          ? backwards
            ? editor.getBuffer().getEndPosition()
            : { row: 0, column: 0 }
          : point;
        return this.indexedResult(anchor, backwards, wrapped || inclusive || adjacent);
      }
      const start = wrapped
        ? backwards
          ? sessions.length - 1
          : 0
        : sessionAt(sessions, offset, backwards);
      for (let i = start; i >= 0 && i < sessions.length; i += step) {
        const session = sessions[i];
        const at = wrapped ? (backwards ? session.end + 1 : session.start) : offset;
        const candidate = await session.findNear(at, {
          backwards,
          inclusive: wrapped || inclusive || adjacent,
        });
        if (!current()) return;
        if (candidate) return { ...candidate, sessionIndex: i };
      }
    };
    try {
      let result = await seek(false);
      let wrapped = null;
      if (!result && current()) {
        result = await seek(true);
        wrapped = backwards ? "down" : "up";
      }
      if (!result || !current()) return { found: false, wrapped: null };
      if (result.index < 0 && this.sessions[result.sessionIndex].complete) {
        const resolved = await this.sessions[result.sessionIndex].findNear(result.start, {
          inclusive: true,
          allowLocal: false,
        });
        if (!current()) return { found: false, wrapped: null };
        if (resolved?.start === result.start)
          result = { ...resolved, sessionIndex: result.sessionIndex };
      }
      editor.unfoldBufferRow(result.range.start.row);
      if (!current()) return { found: false, wrapped: null };
      this.currentResult = result;
      this.withResultSelection(() =>
        editor.setSelectedBufferRange(result.range, { flash: !live, autoscroll: false }),
      );
      if (!current()) return { found: false, wrapped: null };
      editor.scrollToCursorPosition({ mode });
      this.scheduleViewport();
      this.emitter.emit("did-change-current-result", null);
      return { found: true, wrapped };
    } catch (error) {
      this.handleAsyncError(error, generation);
      return { found: false, wrapped: null };
    }
  }

  async selectAllMatches(options) {
    const generation = this.searchGeneration;
    try {
      await this.searchPromise;
      if (generation !== this.searchGeneration) return { found: false, wrapped: null };
      if (this.totalCount > MAX_MARKERS) {
        this.emitter.emit(
          "did-error",
          new Error(
            `Select All is limited to ${MAX_MARKERS} selections. All ${this.totalCount} matches remain available to Find Next and Replace All.`,
          ),
        );
        return { found: false, wrapped: null };
      }
      const ranges = this.indexedRanges ?? [];
      if (!this.indexedRanges) {
        for (const session of this.sessions)
          for await (const match of session.matches()) ranges.push(session.range(match));
      }
      if (generation !== this.searchGeneration) return { found: false, wrapped: null };
      if (ranges.length)
        this.withResultSelection(() =>
          this.editor.setSelectedBufferRanges(ranges, { autoscroll: true, ...options }),
        );
      return { found: ranges.length > 0, wrapped: null };
    } catch (error) {
      this.handleAsyncError(error, generation);
      return { found: false, wrapped: null };
    }
  }

  async replaceAllMatches(replacement, onlyCurrent = false) {
    const editor = this.replacementEditor(replacement);
    if (!editor) return false;
    const buffer = editor.getBuffer();
    const regex = this.getFindPatternRegex(buffer.hasAstral?.());
    if (!regex) return false;
    const options = this.findOptions;
    const query = options.queryRevision;
    const ranges = this.getSearchRanges();
    const current = this.currentResult;
    if (onlyCurrent && !current) return false;
    // Stop moving the layer during preparation, but leave the last committed
    // highlights visible until we have the replacement text.
    this.cancelSearch({ keepHighlight: true });
    const generation = this.searchGeneration;
    const isCurrent = () =>
      generation === this.searchGeneration &&
      query === options.queryRevision &&
      !editor.isDestroyed() &&
      !editor.isReadOnly();
    this.searchController = new AbortController();
    const operation = (this.replacement = {});
    try {
      await buffer.replaceAllMatches(
        regex,
        options.useRegex ? escapeHelper.unescapeEscapeSequence(replacement) : replacement,
        {
          ranges,
          onlyMatch: onlyCurrent ? { start: current.start, end: current.end } : undefined,
          signal: this.searchController?.signal,
          isCurrent,
          didCommit: () => {
            // The consolidated change event must not cancel our own refresh.
            operation.committedRevision = buffer.getTextRevision();
          },
          literalReplacement: !options.useRegex,
          transformReplacement: lumine.config.get("search-panel.preserveCaseOnReplace")
            ? Util.preserveCase
            : undefined,
        },
      );
      if (generation !== this.searchGeneration) return false;
      await this.recreateMarkers();
    } catch (error) {
      if (generation !== this.searchGeneration || editor.isDestroyed()) return false;
      const stale =
        error.name === "AbortError" || (error.code === "ERR_STALE_EDIT" && !isCurrent());
      const refreshGeneration = this.searchGeneration + 1;
      // A failure before commit leaves text and markers intact. Restart the
      // cancelled query and only report errors belonging to that same search.
      await this.recreateMarkers({ retain: !error.committed });
      if (!stale && this.editor === editor && this.searchGeneration === refreshGeneration) {
        this.error = error;
        this.emitter.emit("did-error", error);
      }
      return false;
    } finally {
      if (this.replacement === operation) this.replacement = null;
    }
  }

  // Even a single insertion can shift all following matches of an
  // overlapping literal or affect lookarounds outside the edited range.
  // For bounded synchronous searches, merge the complete ordered result
  // with the markers already moved by the buffer.
  reconcileMarkers(ranges) {
    const previous = this.markers;
    let index = 0;
    this.markers = ranges.map((range) => {
      while (index < previous.length) {
        const marker = previous[index];
        if (!marker.isDestroyed() && marker.isValid()) {
          const order = marker.getBufferRange().compare(range);
          if (order > 0) break;
          if (order === 0) {
            index++;
            return marker;
          }
        }
        marker.destroy();
        index++;
      }
      return this.createMarker(range);
    });
    while (index < previous.length) previous[index++].destroy();
  }

  bufferStoppedChanging() {
    // The edit may already have been searched explicitly. Keep queued
    // navigation and replacements on that revision and leave idle edits
    // alone without materializing the buffer's lazy change list.
    if (
      (!this.findOptions.findPattern && !this.markers.length) ||
      (this.searchedRevision === this.editor.getBuffer().getTextRevision() &&
        this.searchedQuery === this.findOptions.queryRevision)
    )
      return this.searchPromise;
    const { useRegex, findPattern, inCurrentSelection } = this.findOptions;
    if (
      useRegex &&
      findPattern &&
      findPattern === this.workerPattern &&
      !inCurrentSelection &&
      !this.draftController
    ) {
      const regex = this.getFindPatternRegex(this.editor.getBuffer().hasAstral?.());
      if (regex) return this.previewRegex(findPattern, regex);
    }
    return this.recreateMarkers({ retain: !this.asyncSearch });
  }

  setCurrentMarkerFromSelection(change) {
    if (change && this.asyncSearch && !this.resultSelectionDepth) this.selectionGeneration++;
    if (
      change &&
      this.findOptions.inCurrentSelection &&
      !this.scopeSelectionDirty &&
      !this.resultSelectionDepth &&
      !this.replacing &&
      !change.textChanged &&
      !["undo", "redo", "reload"].includes(change.origin) &&
      (change.selection || this.selectionRevision === this.editor.getBuffer().getTextRevision()) &&
      this.editor.hasNonEmptySelection()
    )
      this.scopeSelectionDirty = true;
    if (
      !this.indexedRanges &&
      !this.markers.length &&
      !this.currentResult &&
      !this.currentResultMarker
    )
      return;
    const changedSelection = change?.selection ?? change;
    if (changedSelection && changedSelection !== this.editor.getLastSelection()) return;

    const selectedRange = this.editor.getSelectedBufferRange();
    const leftResult =
      this.asyncSearch && this.currentResult && !selectedRange.isEqual(this.currentResult.range);
    if (leftResult) this.currentResult = null;
    // A manually selected match is also a valid Replace Current target,
    // even before scrolling has mounted its decoration.
    let selected;
    if (this.indexedRanges && !this.currentResult && !selectedRange.isEmpty()) {
      const hit = this.indexedResult(selectedRange.start, false, true);
      if (hit && selectedRange.isEqual(hit.range)) this.currentResult = selected = hit;
    }
    const marker = this.findMarker(selectedRange) ?? null;

    if (marker === this.currentResultMarker && !leftResult && !selected) return;

    if (this.currentResultMarker) {
      this.resultsLayerDecoration.setPropertiesForMarker(this.currentResultMarker, null);
      this.currentResultMarker = null;
    }

    if (marker && !marker.isDestroyed()) {
      this.resultsLayerDecoration.setPropertiesForMarker(marker, {
        type: "highlight",
        class: "current-result",
      });
      this.currentResultMarker = marker;
    }

    this.emitter.emit("did-change-current-result", this.currentResultMarker);
  }

  findMarker(range) {
    return this.resultLayers?.get(this.editor)?.findMarkers({
      startBufferPosition: range.start,
      endBufferPosition: range.end,
    })[0];
  }

  createMarker(range) {
    // The service exposes the empty layer too, but installing a decoration
    // on every tab switch would invalidate that editor without any hits.
    const layer = this.resultsMarkerLayer;
    this.resultsLayerDecoration ??= this.editor.decorateMarkerLayer(layer, {
      type: "highlight",
      class: "find-result",
    });
    return layer.markBufferRange(range, {
      invalidate: "inside",
    });
  }

  getFindPatternRegex(forceUnicode) {
    try {
      return this.findOptions.getFindPatternRegex(forceUnicode);
    } catch (e) {
      this.error = e;
      this.emitter.emit("did-error", e);
      return null;
    }
  }
};
