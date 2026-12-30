const { CompositeDisposable, Disposable } = require("lumine");

// The `marker.layer` provider: search results on the overview maps.
//
// The private range lookup supplements search.control when a live query
// has a complete index but has only decorated the current viewport.
module.exports = {
  activate() {
    this.service = null;
    this.getOverviewRanges = null;
    // Layers handed over by the marker hub, keyed by editor. The hub builds
    // exactly one layer per editor, so an editor maps to a single layer.
    this.layers = new Map();
    this.published = new Set();
    this.disposables = new CompositeDisposable(
      // Both answers are the same for every editor, so they are subscribed
      // once per package here instead of once per editor.
      lumine.config.observe("search-panel.marker.permanent", (value) => {
        this.permanent = value;
        this.updateLayers();
      }),
      lumine.workspace.onDidChangeActiveTextEditor(() => this.updateLayers()),
    );
  },

  deactivate() {
    this.service = null;
    this.getOverviewRanges = null;
    this.layers?.clear();
    this.published?.clear();
    this.disposables?.dispose();
  },

  updateLayers() {
    if (!this.layers.size) return;
    // A renderer can read a layer independently of search notifications.
    // Include its last nonempty result until the renderer has cleared it.
    const pending = new Set(this.published);
    if (this.service) {
      for (const window of lumine.workspace.getWindows()) {
        const editor = window.getEditorContainer().getActiveEmbeddedTextEditor();
        const layer = this.layers.get(editor);
        if (layer) pending.add(layer);
      }
    }
    for (const layer of pending) {
      if (this.layers.get(layer.editor) === layer) layer.update();
    }
  },

  connect(service, getOverviewRanges, unchangedOverview) {
    this.service = service;
    this.getOverviewRanges = getOverviewRanges;
    const subscriptions = new CompositeDisposable(
      service.onDidUpdate((window) => {
        // Scrolling only changes mounted highlights when we already have
        // all the ranges. The marker hub observes folds and wrapping itself.
        if (!unchangedOverview?.(window)) this.updateLayers();
      }),
      service.onDidChangeFindVisibility(() => this.updateLayers()),
    );
    this.updateLayers();
    return new Disposable(() => {
      this.service = null;
      this.getOverviewRanges = null;
      subscriptions.dispose();
      this.updateLayers();
    });
  },

  provideMarkerLayer() {
    return {
      name: "search-panel",
      description: "Search panel result markers",
      merge: true,
      enabled: "search-panel.marker.enabled",
      threshold: "search-panel.marker.threshold",
      initialize: (layer) => {
        this.layers.set(layer.editor, layer);
        layer.disposables.add(
          new Disposable(() => {
            this.published.delete(layer);
            if (this.layers.get(layer.editor) === layer) this.layers.delete(layer.editor);
          }),
        );
      },
      getItems: (layer) => {
        const { editor } = layer;
        const previous = layer.cache?.get("unwrapped");
        layer.cache?.delete("unwrapped");
        this.published.delete(layer);
        if (!this.service) {
          return [];
        }
        const window = lumine.workspace.getWindowForElement(editor.getElement());
        if (editor !== window?.getEditorContainer().getActiveEmbeddedTextEditor()) return [];
        if (!this.permanent && !this.service.isFindVisible(window)) {
          return [];
        }
        const ranges = this.getOverviewRanges?.(editor, window);
        const items = ranges ?? this.service.resultsMarkerLayerForTextEditor(editor)?.getMarkers();
        if (!items?.length) return [];
        if (this.layers.get(editor) === layer) this.published.add(layer);
        if (ranges) {
          // With no folds, wrapping can only add rows. Checking the last
          // endpoint also accounts for the safety wrap on long lines.
          const last = ranges.at(-1).end;
          if (
            editor.displayLayer?.hasStableUnfoldedRows?.() &&
            editor.screenPositionForBufferPosition(last).row === last.row
          ) {
            // Changing only match widths leaves the overview unchanged.
            // Returning null keeps the hub's merged items without sorting
            // another full copy. A hidden or rewrapped layer drops the cache.
            if (
              previous?.length === ranges.length &&
              ranges.every(
                ({ start, end }, i) => start.row === previous[i].row && end.row === previous[i].end,
              )
            ) {
              layer.cache.set("unwrapped", previous);
              return null;
            }
            const rows = ranges.map(({ start, end }) => ({ row: start.row, end: end.row }));
            layer.cache?.set("unwrapped", rows);
            return rows;
          }
          return ranges.map(({ start, end }) => ({
            row: editor.screenPositionForBufferPosition(start).row,
            end: editor.screenPositionForBufferPosition(end).row,
          }));
        }
        return items.map((marker) => {
          const range = marker.getScreenRange();
          return { row: range.start.row, end: range.end.row };
        });
      },
    };
  },
};
