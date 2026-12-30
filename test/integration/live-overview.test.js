const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");

describe("Live search overview rows", () => {
  let main, control, editor, provider;

  beforeEach(async () => {
    const workspace = lumine.workspace.getElement();
    workspace.style.cssText = "position:fixed;left:0;top:0;width:960px;height:640px";
    globalThis.attachToDOM(workspace);
    editor = await lumine.workspace.open();
    editor.setSoftWrapped(false);
    main = (await lumine.packages.activatePackage("search-panel")).mainModule;
    control = main.provideSearchControl();
    control.showFind();
    provider = main.provideMarkerLayer();
    await control.search("", { useRegex: false, wholeWord: false, inCurrentSelection: false });
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("search-panel");
    await lumine.workspace.discardEditorWindows();
  });

  it("reports all 1500 hits without enumerating the mounted decorations", async (t) => {
    editor.setText("needlework\n".repeat(1500));
    editor.setCursorBufferPosition([0, 0]);
    editor.getBuffer().emitDidStopChangingEvent();
    await waitForFrames(() => editor.getLastVisibleScreenRow() > 0);
    main.findView.findEditor.setText("needle");
    await main.findView.liveSearch();
    const { count, markerCount } = control.getSearchState();
    assert.equal(count, 1500);
    assert.ok(markerCount > 0 && markerCount < count, "Only the viewport should be decorated");
    const layer = control.resultsMarkerLayerForTextEditor(editor);
    const read = t.mock.method(layer, "getMarkers");
    const project = t.mock.method(editor, "screenPositionForBufferPosition");
    const all = provider.getItems({ editor });
    assert.equal(read.mock.callCount(), 0);
    assert.equal(project.mock.callCount(), 1);
    assert.equal(all.length, count);
    assert.deepEqual(all[0], { row: 0, end: 0 });
    assert.deepEqual(all.at(-1), { row: 1499, end: 1499 });
    lumine.config.set("search-panel.marker.permanent", false);
    control.hideFind();
    assert.deepEqual(provider.getItems({ editor }), []);
    control.showFind();
    assert.equal(provider.getItems({ editor }).length, count);
    await control.search("");
    assert.deepEqual(provider.getItems({ editor }), []);
  });

  it("does not invalidate a complete overview when only the viewport changes", async (t) => {
    editor.setText("needlework\n".repeat(1500));
    editor.setCursorBufferPosition([0, 0]);
    editor.getBuffer().emitDidStopChangingEvent();
    await waitForFrames(() => editor.getLastVisibleScreenRow() > 0);
    await control.search("needle");
    const model = main.findModel;
    const markers = t.mock.fn();
    const overview = t.mock.method(require("../../lib/marker-layer"), "updateLayers");
    const subscription = control.onDidUpdate(markers);
    t.after(() => subscription.dispose());
    editor.setScrollTopRow(1210);
    await waitForFrames(() => editor.getFirstVisibleScreenRow() > 1100);
    await model.refreshViewport();
    assert.ok(markers.mock.callCount() > 0, "marker consumers should see a viewport refill");
    assert.equal(overview.mock.callCount(), 0);
    assert.equal(provider.getItems({ editor }).length, 1500);
    await control.search("missing");
    assert.ok(overview.mock.callCount() > 0, "a new search must update the overview");
    assert.deepEqual(provider.getItems({ editor }), []);
  });

  it("reprojects both endpoints after wrapping and folding", (t) => {
    editor.setText("a".repeat(100) + "\nsecond\nthird\nfourth");
    const ranges = [
      { start: { row: 0, column: 10 }, end: { row: 0, column: 75 } },
      { start: { row: 2, column: 1 }, end: { row: 3, column: 1 } },
    ];
    t.mock.method(main.findModel, "getOverviewRanges", () => ranges);
    const read = () => provider.getItems({ editor });
    assert.deepEqual(read(), [
      { row: 0, end: 0 },
      { row: 2, end: 3 },
    ]);
    editor.displayLayer.reset({ softWrapColumn: 20 });
    const wrapped = read();
    assert.ok(wrapped[0].end > wrapped[0].row);
    editor.foldBufferRange([
      [0, 40],
      [2, 3],
    ]);
    const folded = read();
    assert.ok(folded[1].row < wrapped[1].row);
    assert.deepEqual(
      folded,
      ranges.map((range) => {
        const { start, end } = editor.screenRangeForBufferRange(range);
        return { row: start.row, end: end.row };
      }),
    );
  });

  it("skips a width-only update and restores identical overview rows after hiding", async () => {
    editor.setText("needlework\n".repeat(1500));
    editor.setCursorBufferPosition([0, 0]);
    editor.getBuffer().emitDidStopChangingEvent();
    await waitForFrames(() => editor.getLastVisibleScreenRow() > 0);
    const layer = { editor, cache: new Map() };
    await control.search("nee");
    assert.equal(provider.getItems(layer).length, 1500);
    await control.search("needle");
    assert.equal(provider.getItems(layer), null);
    lumine.config.set("search-panel.marker.permanent", false);
    control.hideFind();
    assert.deepEqual(provider.getItems(layer), []);
    control.showFind();
    assert.equal(provider.getItems(layer).length, 1500);
    editor.foldBufferRange([
      [0, 1],
      [10, 2],
    ]);
    assert.ok(provider.getItems(layer).at(-1).row < 1499);
  });

  it("reads only the active editor's own window and retires the old tab", async (t) => {
    editor.setText("first\nsecond");
    const extra = await lumine.workspace.openEditorWindow({ show: false });
    const pane = extra.getEditorContainer().getActivePane();
    const other = lumine.workspace.buildTextEditor();
    other.setText("another\neditor\nhere");
    pane.activateItem(other, { activatePane: true });
    control.showFind(extra);
    const hit = (row) => [{ start: { row, column: 0 }, end: { row, column: 2 } }];
    t.mock.method(main.findModel, "getOverviewRanges", () => hit(1));
    const remote = t.mock.method(main.windowFinds.get(extra).model, "getOverviewRanges", () =>
      hit(2),
    );
    assert.deepEqual(provider.getItems({ editor }), [{ row: 1, end: 1 }]);
    assert.deepEqual(provider.getItems({ editor: other }), [{ row: 2, end: 2 }]);
    pane.activateItem(lumine.workspace.buildTextEditor());
    remote.mock.resetCalls();
    assert.deepEqual(provider.getItems({ editor: other }), []);
    assert.equal(remote.mock.callCount(), 0);
  });
});
