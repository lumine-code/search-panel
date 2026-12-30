const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { Disposable } = require("lumine");

describe("Search runtime ownership", () => {
  let main;

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage("search-panel")).mainModule;
  });

  afterEach(async () => {
    if (lumine.packages.isPackageActive("search-panel"))
      await lumine.packages.deactivatePackage("search-panel");
    await lumine.workspace.discardEditorWindows();
  });

  it("retires layers on active, inactive and service-only editors across reloads", async (t) => {
    const first = await lumine.workspace.open();
    const second = await lumine.workspace.open();
    const idle = lumine.workspace.buildTextEditor();
    t.after(() => idle.destroy());
    const pane = lumine.workspace.paneForItem(first);
    first.setText("hit here");
    second.setText("another hit");
    const resolveView = t.mock.method(idle, "getElement");
    const unrelated = first.addMarkerLayer();
    t.after(() => unrelated.destroy());
    for (let cycle = 0; cycle < 3; cycle++) {
      if (cycle) main = (await lumine.packages.activatePackage("search-panel")).mainModule;
      const service = main.provideSearchControl();
      pane.activateItem(first);
      await service.search("hit");
      const firstLayer = service.resultsMarkerLayerForTextEditor(first);
      assert.equal(firstLayer.getMarkerCount(), 1);
      pane.activateItem(second);
      const secondLayer = service.resultsMarkerLayerForTextEditor(second);
      const idleLayer = service.resultsMarkerLayerForTextEditor(idle);
      assert.equal(resolveView.mock.callCount(), 0);
      assert.equal(firstLayer.getMarkerCount(), 0);
      assert.equal(secondLayer.getMarkerCount(), 1);
      const model = main.findModel;
      await lumine.packages.deactivatePackage("search-panel");
      assert.ok(model.getEditor() == null, "The retired model must release its editor");
      for (const [editor, layer] of [
        [first, firstLayer],
        [second, secondLayer],
        [idle, idleLayer],
      ]) {
        assert.ok(layer.isDestroyed(), "The retired generation should own no live layers");
        assert.ok(!editor.getBuffer().getMarkerLayer(layer.id), "Release the buffer index too");
      }
      assert.equal(unrelated.isDestroyed(), false);
      await lumine.packages.unloadPackage("search-panel");
    }
  });

  it("shares the layer on a window transfer and forgets a destroyed editor immediately", async () => {
    const { workspace } = lumine;
    const editor = await workspace.open();
    editor.setText("word word");
    const service = main.provideSearchControl();
    await service.search("word");
    const layer = service.resultsMarkerLayerForTextEditor(editor);
    const extra = await workspace.openEditorWindow({ show: false });
    const targetPane = extra.getEditorContainer().getActivePane();
    service.showFind(extra);
    await workspace.movePaneItem(editor, { targetPane });
    await service.search("word", {}, extra);
    assert.ok(service.resultsMarkerLayerForTextEditor(editor) === layer, "Keep the live layer");
    assert.equal(layer.getMarkerCount(), 2);
    await workspace.attachWindow(extra);
    assert.ok(
      service.resultsMarkerLayerForTextEditor(editor) === layer,
      "Keep the returning layer",
    );
    editor.destroy();
    assert.equal(layer.isDestroyed(), true);
    assert.equal(main.findModel.resultLayers.has(editor), false);
    assert.ok(!service.resultsMarkerLayerForTextEditor(editor), "Never revive a destroyed editor");
  });

  it("deactivates the current adapter and ignores a retired provider lease", async (t) => {
    const item = { element: document.createElement("div"), getTitle: () => "Searchable item" };
    await lumine.workspace.open(item);
    const adapter = {
      search() {},
      getResultCount: () => 1,
      getCurrentResultIndex: () => -1,
      onDidUpdate: () => new Disposable(),
      onDidChangeCurrentResult: () => new Disposable(),
      deactivate: t.mock.fn(),
    };
    const provider = {
      handlesItem: (candidate) => candidate === item,
      getAdapterForItem: () => adapter,
    };
    const old = main.consumeSearchAdapter(provider);
    main.createFindView();
    assert.ok(main.activeTarget.adapter === adapter, "Activate the adapter");
    await lumine.packages.deactivatePackage("search-panel");
    assert.equal(adapter.deactivate.mock.callCount(), 1);
    assert.ok(!main.activeTarget, "Release the adapter after deactivation");
    main = (await lumine.packages.activatePackage("search-panel")).mainModule;
    const current = main.consumeSearchAdapter(provider);
    t.after(() => current.dispose());
    main.createFindView();
    old.dispose();
    assert.ok(main.activeTarget.adapter === adapter, "Preserve the new service connection");
    assert.equal(adapter.deactivate.mock.callCount(), 1);
  });

  it("drops the selected-word subscriptions even when the selection survives deactivation", async (t) => {
    const editor = await lumine.workspace.open();
    editor.setText("word word");
    editor.setCursorBufferPosition([0, 1]);
    main.ensureRuntime();
    const selection = editor.getLastSelection();
    const changes = t.mock.method(selection, "onDidChangeBufferRange");
    const destroyed = t.mock.method(selection, "onDidDestroy");
    lumine.commands.dispatch(editor.getElement(), "search-panel:select-next");
    assert.equal(editor.getSelectedText(), "word");
    const leases = [changes, destroyed].map((fn) => fn.mock.calls.at(-1).result);
    assert.ok(leases.every((lease) => !lease.disposed));
    await lumine.packages.deactivatePackage("search-panel");
    assert.ok(leases.every((lease) => lease.disposed));
    assert.equal(editor.getSelectedText(), "word");
  });
});
