const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { CompositeDisposable, Emitter } = require("lumine");

describe("search-panel marker layer", () => {
  let workspaceElement, editor, mainModule, provider, layer, service, consumerDisposable;

  // Minimal stand-in for the layer object a renderer passes to `initialize` and
  // `getItems` (see lib/layer.js in the marker package).
  function makeLayer(t, targetEditor) {
    const fake = {
      editor: targetEditor,
      props: provider,
      cache: new Map(),
      items: [],
      disposables: new CompositeDisposable(),
    };
    fake.update = t.mock.fn(() => {
      const items = provider.getItems(fake);
      if (items) {
        fake.items = items;
      }
    });
    fake.updateSync = fake.update;
    if (provider.initialize) {
      provider.initialize(fake);
    }
    return fake;
  }

  // Fake service mirroring the shape of this package's provideSearchControl(),
  // so the specs control visibility and results directly.
  function makeFakeService() {
    const emitter = new Emitter();
    return {
      emitter,
      visible: false,
      markerLayers: new Map(),
      resultsMarkerLayerForTextEditor(targetEditor) {
        return this.markerLayers.get(targetEditor) || null;
      },
      isFindVisible() {
        return this.visible;
      },
      onDidUpdate: (callback) => emitter.on("did-update", callback),
      onDidChangeFindVisibility: (callback) => emitter.on("did-change-find-visibility", callback),
    };
  }

  function markResults(...ranges) {
    const markerLayer = editor.addMarkerLayer();
    for (const range of ranges) {
      markerLayer.markScreenRange(range);
    }
    service.markerLayers.set(editor, markerLayer);
    return markerLayer;
  }

  function emitUpdate() {
    service.emitter.emit("did-update");
  }

  beforeEach(async (t) => {
    workspaceElement = lumine.views.getView(lumine.workspace);
    globalThis.attachToDOM(workspaceElement);
    // The window shares one config across specs, so the keys this suite touches
    // start from their schema defaults.
    lumine.config.unset("search-panel.marker.permanent");
    lumine.config.unset("search-panel.marker.threshold");
    // search-panel activates on command, so trigger one and await activation.
    const activationPromise = lumine.packages.activatePackage("search-panel");
    lumine.commands.dispatch(workspaceElement, "search-panel:show");
    const pack = await activationPromise;
    mainModule = pack.mainModule;
    // activate() wired the layer to the real search.control service; these
    // specs drive a fake one instead.
    mainModule.markerLayerConnection.dispose();
    mainModule.markerLayerConnection = null;
    provider = mainModule.provideMarkerLayer();
    editor = await lumine.workspace.open();
    editor.setText(Array(50).fill("hello world").join("\n"));
    layer = makeLayer(t, editor);
    service = makeFakeService();
    consumerDisposable = mainModule.markerLayer.connect(service);
  });

  afterEach(() => {
    consumerDisposable.dispose();
    layer.disposables.dispose();
  });

  it("activates and provides a marker layer descriptor", () => {
    assert.equal(lumine.packages.isPackageActive("search-panel"), true);
    assert.equal(provider.name, "search-panel");
    assert.equal(typeof provider.description, "string");
    assert.equal(provider.merge, true);
    assert.equal(provider.enabled, "search-panel.marker.enabled");
    assert.equal(provider.threshold, "search-panel.marker.threshold");
    assert.equal(typeof provider.initialize, "function");
    assert.equal(typeof provider.getItems, "function");
  });

  it("pushes search result markers of the active editor to the layer", () => {
    markResults(
      [
        [2, 0],
        [2, 5],
      ],
      [
        [10, 0],
        [11, 5],
      ],
    );
    emitUpdate();
    assert.ok(layer.update.mock.callCount() > 0);
    assert.deepEqual(layer.items, [
      { row: 2, end: 2 },
      { row: 10, end: 11 },
    ]);
  });

  it("forgets the editor once its layer detaches", () => {
    layer.disposables.dispose();
    // Consuming the service in the setup already pushed once; only calls
    // arriving after the detach are the regression.
    layer.update.mock.resetCalls();

    markResults([
      [2, 0],
      [2, 5],
    ]);
    emitUpdate();

    assert.equal(layer.update.mock.callCount(), 0);
    assert.equal(mainModule.markerLayer.layers.has(editor), false);
  });

  it("returns raw ranges and leaves sorting and merging to the host", () => {
    // Created out of document order on purpose.
    markResults(
      [
        [20, 0],
        [20, 5],
      ],
      [
        [3, 0],
        [3, 5],
      ],
    );
    emitUpdate();
    assert.deepEqual(layer.items, [
      { row: 20, end: 20 },
      { row: 3, end: 3 },
    ]);
  });

  it("clears the markers when the find panel closes and permanent is disabled", () => {
    lumine.config.set("search-panel.marker.permanent", false);
    markResults([
      [2, 0],
      [2, 5],
    ]);

    service.visible = true;
    emitUpdate();
    assert.deepEqual(layer.items, [{ row: 2, end: 2 }]);

    service.visible = false;
    service.emitter.emit("did-change-find-visibility");
    assert.deepEqual(layer.items, []);
  });

  it("clears the markers in editors that are not active", async () => {
    markResults([
      [2, 0],
      [2, 5],
    ]);
    emitUpdate();
    assert.equal(layer.items.length, 1);

    await lumine.workspace.open();
    emitUpdate();
    assert.deepEqual(layer.items, []);
  });

  it("clears outgoing results once and skips unrelated inactive editors", async (t) => {
    markResults([
      [2, 0],
      [2, 5],
    ]);
    emitUpdate();
    assert.equal(layer.items.length, 1);
    const active = await lumine.workspace.open();
    const next = makeLayer(t, active);
    t.after(() => next.disposables.dispose());
    emitUpdate();
    assert.deepEqual(layer.items, []);
    layer.update.mock.resetCalls();
    next.update.mock.resetCalls();
    emitUpdate();
    assert.equal(layer.update.mock.callCount(), 0);
    assert.equal(next.update.mock.callCount(), 1);
    lumine.workspace.getCenter().getActivePane().activateItem(editor);
    assert.deepEqual(layer.items, [{ row: 2, end: 2 }]);
  });

  it("refreshes the selected editor in each window and clears a replaced selection", async (t) => {
    const extra = await lumine.workspace.openEditorWindow({ show: false });
    const pane = extra.getEditorContainer().getActivePane();
    const other = lumine.workspace.buildTextEditor();
    other.setText("match");
    pane.activateItem(other);
    const second = makeLayer(t, other);
    t.after(() => second.disposables.dispose());
    const results = other.addMarkerLayer();
    results.markScreenRange([
      [0, 0],
      [0, 5],
    ]);
    service.markerLayers.set(other, results);
    markResults([
      [3, 0],
      [3, 5],
    ]);
    emitUpdate();
    assert.deepEqual(layer.items, [{ row: 3, end: 3 }]);
    assert.deepEqual(second.items, [{ row: 0, end: 0 }]);
    pane.activateItem(lumine.workspace.buildTextEditor());
    emitUpdate();
    assert.deepEqual(layer.items, [{ row: 3, end: 3 }]);
    assert.deepEqual(second.items, []);
  });

  it("clears the layers and stops updating once the consumer is disposed", () => {
    markResults([
      [2, 0],
      [2, 5],
    ]);
    emitUpdate();
    assert.equal(layer.items.length, 1);

    consumerDisposable.dispose();
    assert.equal(mainModule.markerLayer.service, null);
    assert.deepEqual(layer.items, []);

    layer.update.mock.resetCalls();
    service.emitter.emit("did-update");
    assert.equal(layer.update.mock.callCount(), 0);
  });
});
