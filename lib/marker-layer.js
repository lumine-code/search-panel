const { CompositeDisposable, Disposable } = require("lumine");

// The `marker.layer` provider: search results on the overview maps.
//
// Wired by find.js to the package's own `search.control` service — the same
// contract an external consumer would get. Nothing goes through `layer.cache`:
// results follow the active editor of each window, the panel's
// visibility and the permanent setting, so `getItems` pulls live from the
// service on every update instead of holding a copy per layer.
module.exports = {
  activate() {
    this.service = null;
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

  connect(service) {
    this.service = service;
    const subscriptions = new CompositeDisposable(
      service.onDidUpdate(() => this.updateLayers()),
      service.onDidChangeFindVisibility(() => this.updateLayers()),
    );
    this.updateLayers();
    return new Disposable(() => {
      this.service = null;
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
        this.published.delete(layer);
        if (!this.service) {
          return [];
        }
        const window = lumine.workspace.getWindowForElement(editor.getElement());
        if (editor !== window?.getEditorContainer().getActiveEmbeddedTextEditor()) return [];
        if (!this.permanent && !this.service.isFindVisible(window)) {
          return [];
        }
        const markerLayer = this.service.resultsMarkerLayerForTextEditor(editor);
        if (!markerLayer) {
          return [];
        }
        const markers = markerLayer.getMarkers();
        if (markers.length && this.layers.get(editor) === layer) this.published.add(layer);
        return markers.map((marker) => {
          const range = marker.getScreenRange();
          return { row: range.start.row, end: range.end.row };
        });
      },
    };
  },
};
