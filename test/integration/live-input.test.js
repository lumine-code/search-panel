const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");

const frame = () => new Promise(requestAnimationFrame);

describe("Live document search", () => {
  let editor, control, model, view, field, main;
  beforeEach(async () => {
    const workspace = lumine.workspace.getElement();
    workspace.style.cssText = "position:fixed;left:0;top:0;width:960px;height:640px";
    globalThis.attachToDOM(workspace);
    editor = await lumine.workspace.open();
    editor.setText("needle\nneedle\nneedle");
    editor.setCursorBufferPosition([0, 0]);
    main = (await lumine.packages.activatePackage("search-panel")).mainModule;
    lumine.config.set("search-panel.liveSearchMinimumCharacters", 3);
    lumine.config.set("search-panel.scrollToResultOnLiveSearch", false);
    control = main.provideSearchControl();
    control.showFind();
    view = main.findView;
    model = main.findModel;
    field = view.findEditor;
    await control.search("", { useRegex: false, wholeWord: false, caseSensitive: true });
    await frame();
    assert.ok(editor.element.clientHeight > 0 && field.element.hasFocus());
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("search-panel");
  });

  it("collapses synchronous edits and does not repeat the search on idle", async (t) => {
    const scan = t.mock.method(editor.getBuffer(), "createSearch");
    field.insertText("nee");
    field.insertText("dl");
    field.backspace();
    assert.equal(scan.mock.callCount(), 0);
    await frame();
    assert.equal(scan.mock.callCount(), 1);
    assert.equal(view.refs.resultCounter.textContent, "3 found");
    assert.equal(model.markers[0].getBufferRange().end.column, 4);
    field.getBuffer().emitDidStopChangingEvent();
    assert.equal(scan.mock.callCount(), 1);
    field.setText("ne");
    await frame();
    assert.equal(model.getResultCount(), 0);
    assert.equal(view.refs.resultCounter.textContent, "");
    field.setText("n");
    await view.findNext();
    await frame();
    assert.equal(editor.getSelectedText(), "n");
    assert.equal(model.getResultCount(), 3);
    assert.equal(scan.mock.callCount(), 2);
  });

  it("prepares the first edit before paint and coalesces later edits until the frame", async (t) => {
    const scan = t.mock.method(editor.getBuffer(), "createSearch");
    field.setText("nee");
    await Promise.resolve();
    assert.equal(model.getFindOptions().findPattern, "nee");
    field.setText("need");
    await Promise.resolve();
    field.setText("needle");
    await Promise.resolve();
    assert.equal(scan.mock.callCount(), 1);
    await frame();
    assert.equal(scan.mock.callCount(), 2);
    assert.equal(model.getFindOptions().findPattern, "needle");
    assert.equal(model.markers[0].getBufferRange().end.column, 6);
  });

  it("keeps the same live hit without a flash, wrap icon or intermediate history", async (t) => {
    lumine.config.set("search-panel.scrollToResultOnLiveSearch", true);
    const select = t.mock.method(editor, "setSelectedBufferRange");
    const store = t.mock.method(view.findHistoryCycler, "store");
    const wrap = t.mock.method(view, "showWrapIcon");
    for (const draft of ["nee", "need", "needle", "nee"]) {
      field.setText(draft);
      await frame();
      assert.equal(editor.getSelectedText(), draft);
      assert.equal(editor.getSelectedBufferRange().start.row, 0);
      assert.equal(select.mock.calls.at(-1).arguments[1].flash, false);
    }
    assert.equal(store.mock.callCount(), 0);
    assert.equal(wrap.mock.callCount(), 0);
    await view.findNext();
    assert.equal(editor.getSelectedBufferRange().start.row, 1);
    assert.equal(select.mock.calls.at(-1).arguments[1].flash, true);
    assert.equal(store.mock.callCount(), 1);
  });

  it("retires queued input on hide and ignores edits from the shared project field", async (t) => {
    const scan = t.mock.method(editor.getBuffer(), "createSearch");
    field.setText("need");
    control.hideFind();
    await frame();
    assert.equal(scan.mock.callCount(), 0);
    control.showProjectFind();
    main.projectFindView.findEditor.setText("needle");
    field.getBuffer().emitDidStopChangingEvent();
    await frame();
    assert.equal(scan.mock.callCount(), 0);
    control.showFind();
    await frame();
    assert.equal(model.getResultCount(), 3);
    assert.equal(scan.mock.callCount(), 1);
    field.setText("other");
    await lumine.packages.deactivatePackage("search-panel");
    await frame();
    assert.equal(scan.mock.callCount(), 1);
  });

  it("starts a valid regex before idle and lets Enter supersede the queued draft", async (t) => {
    await control.search("", { useRegex: true });
    const scan = t.mock.method(editor.getBuffer(), "createSearch");
    field.setText("nee(");
    await frame();
    assert.equal(model.error, null);
    field.setText("nee(d)");
    await frame();
    assert.equal(scan.mock.callCount(), 1);
    await conditionPromise(
      () => model.getResultCount() === 3,
      "the current regex worker to finish",
    );
    field.getBuffer().emitDidStopChangingEvent();
    assert.equal(scan.mock.callCount(), 1);
    field.setText("n.e");
    await view.findNext();
    field.getBuffer().emitDidStopChangingEvent();
    assert.equal(scan.mock.callCount(), 2);
    assert.equal(editor.getSelectedText(), "nee");
  });

  it("only prepares a worker for a visible regex field and releases unused preparations", async (t) => {
    const buffer = editor.getBuffer();
    const dispose = t.mock.fn();
    const prepare = t.mock.fn(() => ({ dispose }));
    buffer.prepareSearchWorker = prepare;
    t.after(() => delete buffer.prepareSearchWorker);
    await control.search("", { caseSensitive: false });
    assert.equal(prepare.mock.callCount(), 0);
    await control.search("", { useRegex: true });
    assert.equal(prepare.mock.callCount(), 1);
    control.hideFind();
    assert.equal(dispose.mock.callCount(), 1);
    await control.search("", { useRegex: false });
    await control.search("", { useRegex: true });
    assert.equal(prepare.mock.callCount(), 1);
    control.showFind();
    assert.equal(prepare.mock.callCount(), 2);
    await control.search("", { useRegex: false });
    assert.equal(dispose.mock.callCount(), 2);
  });

  it("publishes the new viewport before the count without an empty layer or decreasing progress", async (t) => {
    editor.setText("needle\n".repeat(30000));
    editor.setCursorBufferPosition([0, 0]);
    editor.getBuffer().emitDidStopChangingEvent();
    await control.search("nee");
    await model.refreshViewport();
    assert.ok(model.markers.length > 1);
    const first = model.markers[0];
    const sizes = [],
      counts = [];
    const layer = model.resultsMarkerLayer;
    const update = layer.onDidUpdate(() => sizes.push(layer.getMarkerCount()));
    const notice = model.onDidUpdate(() => counts.push(model.getResultCount()));
    t.after(() => {
      update.dispose();
      notice.dispose();
    });
    field.setText("needle");
    view.liveSearch();
    assert.ok(model.pending);
    assert.ok(sizes.length > 0 && sizes.every((size) => size > 0));
    assert.equal(view.refs.resultCounter.textContent, model.markers.length + "+");
    assert.ok(view.element.classList.contains("has-results"));
    assert.ok(model.markers.every((marker) => marker.getBufferRange().end.column === 6));
    assert.ok(model.markers[0] === first, "the live viewport reuses the visible prefix");
    await model.searchPromise;
    assert.equal(view.refs.resultCounter.textContent, "30000 found");
    assert.deepEqual(
      counts,
      counts.toSorted((a, b) => a - b),
    );
  });

  it("matches the original phase of overlapping candidates on a wrapped row", async (t) => {
    editor.setText("a".repeat(230) + "\n" + "padding\n".repeat(20000));
    editor.getBuffer().emitDidStopChangingEvent();
    // Five columns per wrapped screen row places the leading reserve at
    // column 20, in the middle of the match that starts at column 18.
    const visible = t.mock.method(editor, "getVisibleRowRange", () => [16, 17]);
    const translate = editor.bufferPositionForScreenPosition.bind(editor);
    const position = t.mock.method(editor, "bufferPositionForScreenPosition", (point, ...args) =>
      Array.isArray(point) ? { row: 0, column: point[0] * 5 } : translate(point, ...args),
    );
    try {
      field.setText("aaa");
      view.liveSearch();
      const starts = model.markers.map((marker) => marker.getBufferRange().start.column);
      assert.equal(starts[0], 18);
      assert.ok(starts.every((column) => column % 3 === 0));
    } finally {
      position.mock.restore();
      visible.mock.restore();
      await model.searchPromise;
    }
  });
});
