const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const FindOptions = require("../../lib/find-options");
const BufferSearch = require("../../lib/buffer-search");

describe("buffer find highlight publication", () => {
  let editor, model;

  beforeEach(() => {
    editor = lumine.workspace.buildTextEditor();
    editor.setSoftWrapped(false);
    model = new BufferSearch(
      new FindOptions({
        useRegex: false,
        caseSensitive: true,
        wholeWord: false,
        inCurrentSelection: false,
      }),
    );
    model.setEditor(editor);
  });

  afterEach(() => {
    model.destroy();
    editor.destroy();
  });

  it("allocates a layer only for a hit or an explicit consumer and reuses it on return", (t) => {
    const second = lumine.workspace.buildTextEditor();
    t.after(() => second.destroy());
    second.setText("hit here");
    const add = t.mock.method(second, "addMarkerLayer");
    model.setEditor(second);
    model.search("missing");
    model.setEditor(editor);
    model.setEditor(second);
    assert.equal(add.mock.callCount(), 0);

    const layer = model.resultsMarkerLayerForTextEditor(second);
    assert.equal(layer.getMarkerCount(), 0);
    model.search("hit");
    assert.ok(model.resultsMarkerLayer === layer, "The consumer should keep its original layer");
    assert.equal(layer.getMarkerCount(), 1);
    model.setEditor(editor);
    assert.equal(layer.getMarkerCount(), 0);
    model.setEditor(second);
    assert.equal(layer.getMarkerCount(), 1);
    assert.equal(add.mock.callCount(), 1);
  });

  it("keeps the active marker layer available without decorating empty searches", (t) => {
    editor.setText("hit other hit");
    const decorate = t.mock.method(editor, "decorateMarkerLayer");
    model.setEditor(null);
    model.setEditor(editor);
    model.search("absent");
    assert.equal(model.resultsMarkerLayer.getMarkerCount(), 0);
    assert.equal(decorate.mock.callCount(), 0);
    model.search("hit");
    model.search("other");
    assert.equal(decorate.mock.callCount(), 1);
    assert.equal(model.resultsMarkerLayer.getMarkerCount(), 1);
  });

  it("publishes only the final layer when switching between dense synchronous queries", () => {
    editor.setText("hit other\n".repeat(1500));
    const sizes = [];
    const subscription = model.resultsMarkerLayer.onDidUpdate(() =>
      sizes.push(model.resultsMarkerLayer.getMarkerCount()),
    );
    try {
      model.search("hit");
      model.search("other");
      model.search("");
      assert.deepEqual(sizes, [1500, 1500, 0]);
    } finally {
      subscription.dispose();
    }
  });

  it("clears the previous highlights before an error observer starts a new query", () => {
    editor.setText("hit other hit");
    model.search("hit");
    let seen;
    model.onDidError(() => {
      seen = model.resultsMarkerLayer.getMarkerCount();
      model.search("other");
    });
    model.search("[", { useRegex: true });
    assert.equal(seen, 0);
    assert.equal(model.error, null);
    assert.equal(model.getResultCount(), 1);
    assert.equal(model.markers[0].getStartBufferPosition().column, 4);
  });

  it("reuses the bounded scan's session without converting discarded offsets to positions", async (t) => {
    editor.setText("hit\n".repeat(3000));
    const buffer = editor.getBuffer();
    const createSearch = buffer.createSearch;
    let projections = 0;
    const search = t.mock.method(buffer, "createSearch", function (...args) {
      const session = createSearch.apply(this, args);
      const range = session.range;
      session.range = function (match) {
        projections++;
        return range.call(this, match);
      };
      return session;
    });
    await model.search("hit");
    assert.equal(model.getResultCount(), 3000);
    assert.equal(search.mock.callCount(), 1);
    assert.equal(projections, 0);
  });

  it("starts a visible tab immediately and refills its reserve while scroll events continue", async (t) => {
    editor.setText("hit\n".repeat(3000));
    let top = 120;
    t.mock.method(editor, "getVisibleRowRange", () => [top, top + 10]);
    t.mock.method(editor.getElement(), "isVisible", () => true);
    const lookup = t.mock.method(model, "refreshViewport");
    const sizes = [];
    const lease = model.resultsMarkerLayer.onDidUpdate(() =>
      sizes.push(model.resultsMarkerLayer.getMarkerCount()),
    );
    try {
      // Selection scopes deliberately use the asynchronous seek path even
      // for a simple literal. Hold that path open across scroll events.
      const search = model.search("hit", { inCurrentSelection: true });
      assert.equal(lookup.mock.callCount(), 1);
      await search;
      await lookup.mock.calls[0].result;
      const count = model.markers.length;
      assert.ok(count > 11);
      assert.deepEqual(sizes, [count]);
      top++;
      model.scheduleViewport("scroll");
      await new Promise((resolve) => requestAnimationFrame(resolve));
      assert.equal(lookup.mock.callCount(), 1);

      const session = model.sessions[0];
      const withSignal = session.withSignal.bind(session);
      const gate = Promise.withResolvers();
      const task = t.mock.method(session, "withSignal", (signal) => {
        const view = withSignal(signal);
        const seek = view.findNear.bind(view);
        view.findNear = async (...args) => {
          await gate.promise;
          return seek(...args);
        };
        return view;
      });
      top = 155;
      model.scheduleViewport("scroll");
      model.scheduleViewport("scroll");
      await new Promise((resolve) => requestAnimationFrame(resolve));
      assert.equal(lookup.mock.callCount(), 2);
      assert.equal(task.mock.callCount(), 1);
      top = 500;
      model.scheduleViewport("scroll");
      top = 350;
      model.scheduleViewport("scroll");
      assert.equal(task.mock.calls[0].arguments[0].aborted, false);
      gate.resolve();
      await lookup.mock.calls[1].result;
      // The obsolete request must never replace the earlier highlights.
      assert.deepEqual(sizes, [count]);
      await waitForFrames(() => lookup.mock.callCount() === 3);
      await lookup.mock.calls[2].result;
      const rows = new Set(model.markers.map((marker) => marker.getStartBufferPosition().row));
      for (let row = top; row <= top + 10; row++) assert.ok(rows.has(row));
      assert.deepEqual(sizes, [count, count]);
    } finally {
      lease.dispose();
    }
  });

  it("does not spend the visible marker budget on an unusually dense preceding row", async (t) => {
    editor.setText("hit ".repeat(3000) + "\n" + "hit\n".repeat(20));
    t.mock.method(editor, "getVisibleRowRange", () => [1, 10]);
    await model.search("hit");
    await model.refreshViewport();
    assert.equal(model.getResultCount(), 3020);
    assert.deepEqual(
      model.markers.map((marker) => marker.getStartBufferPosition().row),
      Array.from({ length: 20 }, (_, i) => i + 1),
    );
  });
});
