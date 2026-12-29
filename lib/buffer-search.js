const { Emitter, CompositeDisposable } = require("lumine");
const FindOptions = require("./find-options");
const escapeHelper = require("./escape-helper");
const Util = require("./util");

const ResultsMarkerLayersByEditor = new WeakMap();
const MAX_MARKERS = 2000;
const ASYNC_SEARCH_UNITS = 128 * 1024;
const VIEWPORT_MARGIN = 12;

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

module.exports = class BufferSearch {
  constructor(findOptions) {
    this.findOptions = findOptions;
    this.emitter = new Emitter();
    this.subscriptions = null;
    this.markers = [];
    this.editor = null;
    this.searchGeneration = 0;
    this.selectionGeneration = 0;
    this.searchPromise = Promise.resolve();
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
    this.resultsMarkerLayer = null;
    this.editor = editor;
    this.selectionRevision = editor?.getBuffer().getTextRevision();
    if (this.subscriptions) this.subscriptions.dispose();
    if (this.editor) {
      this.subscriptions = new CompositeDisposable();
      this.subscriptions.add(
        this.editor.getBuffer().onDidChangeText(() => {
          this.selectionRevision = this.editor.getBuffer().getTextRevision();
          if (
            this.resultSelections &&
            !this.scopeSelectionDirty &&
            !this.editor.hasSelectedBufferRanges(this.resultSelections)
          )
            this.resultSelections = this.editor.getSelectedBufferRanges();
          // An earlier edit observer can already have searched this revision.
          // Cancelling it here would leave no work for the debounced event.
          if (!this.asyncSearch || this.searchedRevision === this.selectionRevision) return;
          this.cancelSearch();
          this.pending = true;
          this.totalCount = 0;
          this.clearMarkers();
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
      this.resultsMarkerLayer = this.resultsMarkerLayerForTextEditor(this.editor);
    }
    this.recreateMarkers();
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

  resultsMarkerLayerForTextEditor(editor) {
    let layer = ResultsMarkerLayersByEditor.get(editor);
    if (!layer) {
      layer = editor.addMarkerLayer({ maintainHistory: false });
      ResultsMarkerLayersByEditor.set(editor, layer);
    }
    return layer;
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

  search(findPattern, otherOptions) {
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
      return this.recreateMarkers();
    }
    return this.searchPromise;
  }

  replace(markers, replacePattern) {
    if (!markers || markers.length === 0 || this.editor.isReadOnly()) return;

    this.findOptions.set({ replacePattern });
    const preserveCaseOnReplace = lumine.config.get("search-panel.preserveCaseOnReplace");

    this.editor.transact(() => {
      let findRegex = null;

      if (this.findOptions.useRegex) {
        findRegex = this.getFindPatternRegex();
        replacePattern = escapeHelper.unescapeEscapeSequence(replacePattern);
      }

      if (markers.length >= 64) {
        const edits = markers
          .map((marker) => {
            const range = marker.getBufferRange();
            const oldText = this.editor.getTextInBufferRange(range);
            let text = findRegex ? oldText.replace(findRegex, replacePattern) : replacePattern;
            if (preserveCaseOnReplace) text = Util.preserveCase(text, oldText);
            return { range, text };
          })
          .sort((a, b) => a.range.start.compare(b.range.start));
        if (
          edits.every(
            (edit, i) =>
              edit.range.start.row === edit.range.end.row &&
              !/[\r\n]/.test(edit.text) &&
              (i === 0 ||
                (edits[i - 1].range.end.compare(edit.range.start) <= 0 &&
                  !edits[i - 1].range.start.isEqual(edit.range.start))),
          )
        ) {
          this.editor.getBuffer().setTextInIndependentRanges(edits);
          const removed = new Set(markers);
          for (const marker of removed) marker.destroy();
          this.markers = this.markers.filter((marker) => !removed.has(marker));
          return;
        }
      }

      for (let i = 0, n = markers.length; i < n; i++) {
        const marker = markers[i];
        const bufferRange = marker.getBufferRange();
        const replacedText = this.editor.getTextInBufferRange(bufferRange);
        let replacementText = findRegex
          ? replacedText.replace(findRegex, replacePattern)
          : replacePattern;
        replacementText = preserveCaseOnReplace
          ? Util.preserveCase(replacementText, replacedText)
          : replacementText;
        this.editor.setTextInBufferRange(bufferRange, replacementText);

        marker.destroy();
        this.markers.splice(this.markers.indexOf(marker), 1);
      }
    });

    return this.emitter.emit("did-update", this.markers.slice());
  }

  destroy() {
    this.cancelSearch();
    this.clearSearchScope();
    this.resultsLayerDecoration?.destroy();
    this.clearMarkers();
    if (this.subscriptions) this.subscriptions.dispose();
  }

  /*
  Section: Private
  */

  clearMarkers() {
    this.markers = [];
    if (this.resultsMarkerLayer?.getMarkerCount()) this.resultsMarkerLayer.clear();
  }

  cancelSearch() {
    this.searchGeneration++;
    this.searchController?.abort();
    this.cancelViewport();
    this.viewportMarkers = null;
    this.countsBeforeSession = [];
    this.pending = false;
    this.currentResult = null;
    if (this.currentResultMarker && !this.currentResultMarker.isDestroyed())
      this.resultsLayerDecoration.setPropertiesForMarker(this.currentResultMarker, null);
    this.currentResultMarker = null;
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

  recreateMarkers({ retain = false } = {}) {
    this.updateSearchScope();
    this.searchedRevision = this.editor?.getBuffer().getTextRevision();
    this.searchedQuery = this.findOptions.queryRevision;
    this.cancelSearch();
    const generation = this.searchGeneration;
    this.totalCount = 0;
    this.error = null;
    this.asyncSearch = false;
    this.searchPromise = Promise.resolve();
    if (!this.editor || !this.findOptions.findPattern) {
      this.clearMarkers();
      this.emitUpdate();
      return this.searchPromise;
    }
    const buffer = this.editor.getBuffer();
    const controller = (this.searchController = new AbortController());
    let sessions, ranges;
    try {
      const regex = this.findOptions.getFindPatternRegex(buffer.hasAstral?.());
      sessions = this.getSearchRanges().map((range) =>
        buffer.createSearch(regex, { range, signal: controller.signal }),
      );
      ranges =
        buffer.getTextSnapshot().length >= ASYNC_SEARCH_UNITS
          ? null
          : collectMarkerRanges(sessions);
    } catch (error) {
      if (generation !== this.searchGeneration) return this.searchPromise;
      this.clearMarkers();
      if (generation !== this.searchGeneration) return this.searchPromise;
      this.error = error;
      this.emitter.emit("did-error", error);
      return this.searchPromise;
    }
    if (generation !== this.searchGeneration) return this.searchPromise;
    // A layer emits synchronously for each individual marker. Observers should
    // see only the final result, including when a query replaces another one.
    this.editor.batchDecorations(() => {
      if (!retain || !ranges) this.clearMarkers();
      if (ranges) this.reconcileMarkers(ranges);
    });
    if (generation !== this.searchGeneration) return this.searchPromise;
    if (ranges === null) return this.startAsyncSearch(sessions, controller);
    this.emitUpdate();
    if (retain && generation === this.searchGeneration) this.setCurrentMarkerFromSelection();
    return this.searchPromise;
  }

  startAsyncSearch(sessions, controller) {
    this.asyncSearch = true;
    this.pending = true;
    this.sessions = sessions;
    const generation = this.searchGeneration;
    // A listener can start another query synchronously. Publish the pending
    // promise first, and never let this query consume the replacement's sessions.
    this.searchPromise = Promise.resolve().then(() => {
      if (!controller.signal.aborted) return this.collectSessions(sessions, generation);
    });
    this.scheduleViewport("show");
    this.emitUpdate();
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
          onProgress: ({ count }) => {
            if (generation !== this.searchGeneration) return;
            const total = completed + count;
            if (total === this.totalCount) return;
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
    if (!this.asyncSearch || !this.sessions?.length || this.searchController?.signal.aborted)
      return;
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
    if (reason === "show") return void this.refreshViewport();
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
      void this.refreshViewport();
    });
  }

  async viewportHits(start, end, signal) {
    const hits = new Map();
    const sessions = this.sessions;
    for (let i = sessionAt(sessions, start); i < sessions.length; i++) {
      const session = sessions[i];
      if (session.start > end || hits.size >= MAX_MARKERS) break;
      const task = session.withSignal(signal);
      const match = await task.findNear(start, { inclusive: true, intersecting: true });
      if (signal.aborted) return;
      if (!match || match.start > end) continue;
      for await (const result of task.matches(match.start)) {
        if (signal.aborted) return;
        if (result.start > end) break;
        hits.set(result.start, result.end);
        if (hits.size >= MAX_MARKERS) break;
      }
    }
    return hits;
  }

  async refreshViewport() {
    if (
      !this.editor ||
      this.editor.isDestroyed() ||
      !this.asyncSearch ||
      !this.sessions.length ||
      this.searchController?.signal.aborted
    )
      return;
    this.cancelViewport();
    const controller = (this.viewportController = new AbortController());
    const generation = this.searchGeneration;
    try {
      const editor = this.editor;
      const [top, bottom] = editor.getVisibleRowRange();
      // The query is independent of layout. A detached view has no rows to
      // decorate until the next visibility or scroll geometry notification.
      if (!Number.isFinite(top) || !Number.isFinite(bottom)) return;
      this.viewportRows = { top, bottom };
      const first = editor.bufferPositionForScreenPosition([Math.max(0, top - VIEWPORT_MARGIN), 0]);
      const last = editor.bufferPositionForScreenPosition([bottom + VIEWPORT_MARGIN + 1, 0]);
      const snapshot = editor.getBuffer().getTextSnapshot();
      const start = snapshot.offsetAt(first),
        end = snapshot.offsetAt(last);
      let hits = await this.viewportHits(start, end, controller.signal);
      if (controller.signal.aborted || generation !== this.searchGeneration) return;
      if (hits.size === MAX_MARKERS) {
        this.viewportRows = null;
        // A single dense row in the leading reserve can exhaust the marker
        // budget. Give visible matches priority, including multiline results
        // beginning above the visible area.
        const visibleStart = snapshot.offsetAt(editor.bufferPositionForScreenPosition([top, 0]));
        if (hits.values().next().value < visibleStart) {
          hits = await this.viewportHits(visibleStart, end, controller.signal);
          if (controller.signal.aborted) return;
        }
      }
      if (this.viewportDirty) {
        const [currentTop, currentBottom] = editor.getVisibleRowRange();
        if (currentTop > bottom + VIEWPORT_MARGIN || currentBottom < top - VIEWPORT_MARGIN) return;
      }
      if (this.currentResult) hits.set(this.currentResult.start, this.currentResult.end);
      const changed = editor.batchDecorations(() => this.publishViewport(snapshot, hits));
      if (changed && generation === this.searchGeneration) this.emitUpdate(true);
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
  publishViewport(snapshot, hits) {
    const previous = this.viewportMarkers;
    const next = new Map();
    const markers = [];
    for (const [start, end] of hits) {
      let marker = previous?.get(start);
      if (!marker || marker.isDestroyed())
        marker = this.createMarker({
          start: snapshot.positionAt(start),
          end: snapshot.positionAt(end),
        });
      next.set(start, marker);
      markers.push(marker);
    }
    if (previous) {
      for (const [start, marker] of previous) {
        if (next.has(start)) continue;
        if (this.currentResultMarker === marker) this.currentResultMarker = null;
        marker.destroy();
      }
    }
    if (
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

  navigationAnchor(backwards) {
    const selection = this.editor.getLastSelection();
    const range = selection.getBufferRange();
    const reversed = selection.isReversed();
    // At the outer edge of a nonempty selection a neighbouring match can
    // start or end exactly at the anchor. A point match must still advance.
    return {
      point: reversed ? range.end : range.start,
      adjacent: !range.isEmpty() && reversed !== backwards,
    };
  }

  async performSelectMatch(direction, { mode = "zone", inclusive = false } = {}) {
    if (!this.editor || !this.sessions?.length || this.searchController?.signal.aborted)
      return { found: false, wrapped: null };
    const generation = this.searchGeneration;
    const editor = this.editor;
    const selection = this.selectionGeneration;
    const current = () =>
      generation === this.searchGeneration &&
      selection === this.selectionGeneration &&
      !editor.isDestroyed();
    const backwards = direction === "previous";
    const { point, adjacent } = this.navigationAnchor(backwards);
    const offset = editor.getBuffer().characterIndexForPosition(point);
    const sessions = this.sessions;
    const step = backwards ? -1 : 1;
    const seek = async (wrapped) => {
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
        editor.setSelectedBufferRange(result.range, { flash: true, autoscroll: false }),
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
      const ranges = [];
      for (const session of this.sessions)
        for await (const match of session.matches()) ranges.push(session.range(match));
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
    const editor = this.editor;
    if (!editor || editor.isReadOnly() || this.replacing) return;
    this.findOptions.set({ replacePattern: replacement });
    const regex = this.getFindPatternRegex(editor.getBuffer().hasAstral?.());
    if (!regex) return;
    const options = this.findOptions;
    let ranges = this.getSearchRanges();
    if (onlyCurrent) {
      if (!this.currentResult) return;
      // Keep original search context for lookbehind, anchors and backreferences.
    }
    const current = this.currentResult;
    this.cancelSearch();
    this.clearMarkers();
    const generation = this.searchGeneration;
    this.searchController = new AbortController();
    this.replacing = true;
    try {
      await editor
        .getBuffer()
        .replaceAllMatches(
          regex,
          options.useRegex ? escapeHelper.unescapeEscapeSequence(replacement) : replacement,
          {
            ranges,
            onlyMatch: onlyCurrent ? { start: current.start, end: current.end } : undefined,
            signal: this.searchController?.signal,
            literalReplacement: !options.useRegex,
            transformReplacement: lumine.config.get("search-panel.preserveCaseOnReplace")
              ? Util.preserveCase
              : undefined,
          },
        );
      if (this.editor === editor) await this.recreateMarkers();
    } catch (error) {
      if (error.committed && this.editor === editor) {
        const refreshGeneration = this.searchGeneration + 1;
        await this.recreateMarkers();
        if (this.editor === editor && this.searchGeneration === refreshGeneration) {
          this.error = error;
          this.emitter.emit("did-error", error);
        }
      } else this.handleAsyncError(error, generation);
    } finally {
      this.replacing = false;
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
    if (!this.markers.length && !this.currentResult && !this.currentResultMarker) return;
    const changedSelection = change?.selection ?? change;
    if (changedSelection && changedSelection !== this.editor.getLastSelection()) return;

    const selectedRange = this.editor.getSelectedBufferRange();
    const leftResult =
      this.asyncSearch && this.currentResult && !selectedRange.isEqual(this.currentResult.range);
    if (leftResult) this.currentResult = null;
    const marker = this.findMarker(selectedRange) ?? null;

    if (marker === this.currentResultMarker && !leftResult) return;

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
    if (this.resultsMarkerLayer) {
      return this.resultsMarkerLayer.findMarkers({
        startBufferPosition: range.start,
        endBufferPosition: range.end,
      })[0];
    }
  }

  createMarker(range) {
    // The service exposes the empty layer too, but installing a decoration
    // on every tab switch would invalidate that editor without any hits.
    this.resultsLayerDecoration ??= this.editor.decorateMarkerLayer(this.resultsMarkerLayer, {
      type: "highlight",
      class: "find-result",
    });
    return this.resultsMarkerLayer.markBufferRange(range, {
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
