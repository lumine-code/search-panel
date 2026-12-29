const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const BufferSearch = require("../../lib/buffer-search");
const FindOptions = require("../../lib/find-options");
const { EditorSearchTarget } = require("../../lib/search-target");

describe("document replacement publication", () => {
  let editor, buffer, model, target;
  beforeEach(() => {
    editor = lumine.workspace.buildTextEditor();
    buffer = editor.getBuffer();
    model = new BufferSearch(
      new FindOptions({
        caseSensitive: true,
        useRegex: false,
        wholeWord: false,
        inCurrentSelection: false,
      }),
    );
    model.setEditor(editor);
    target = new EditorSearchTarget(model);
    lumine.config.set("search-panel.preserveCaseOnReplace", false);
  });

  afterEach(() => {
    model.destroy();
    editor.destroy();
  });

  for (const [pattern, replacement, ending, expected] of [
    ["hit", "one\ntwo", "\r\n", "one\r\ntwo"],
    ["first\nsecond", "single", "\n", "single"],
    ["hit", "hit twice hit", "\n", "hit twice hit"],
  ]) {
    it(`replaces ${JSON.stringify(pattern)} with ${JSON.stringify(replacement)} in a single layout and undo`, async (t) => {
      const source = (pattern + " gap" + ending).repeat(100);
      editor.setText(source);
      buffer.clearUndoStack();
      await model.search(pattern);
      const layouts = t.mock.method(buffer, "updateDisplayLayersForChange");
      const reads = t.mock.method(editor, "getTextInBufferRange");
      const counts = [];
      model.onDidUpdate((markers) => counts.push(markers.length));
      const layers = [];
      const lease = model.resultsMarkerLayer.onDidUpdate(() =>
        layers.push(model.resultsMarkerLayer.getMarkerCount()),
      );
      t.after(() => lease.dispose());
      const hits = expected.includes("hit") ? 200 : 0;
      target.replaceAll(replacement);
      assert.equal(editor.getText(), (expected + " gap" + ending).repeat(100));
      assert.equal(layouts.mock.callCount(), 1);
      assert.equal(reads.mock.callCount(), 0);
      assert.deepEqual(counts, [hits]);
      assert.deepEqual(layers, [hits]);
      await model.bufferStoppedChanging();
      assert.deepEqual(counts, [hits]);
      editor.undo();
      assert.equal(editor.getText(), source);
      editor.redo();
      assert.equal(editor.getText(), (expected + " gap" + ending).repeat(100));
    });
  }

  it("keeps unchanged matches available for a later replacement", () => {
    editor.setText("hit ".repeat(100));
    model.search("hit");
    target.replaceAll("hit");
    assert.equal(model.getResultCount(), 100);
    target.replaceAll("new");
    assert.equal(editor.getText(), "new ".repeat(100));
  });

  it("applies case preservation and leaves a newly formed overlapping match searchable", () => {
    lumine.config.set("search-panel.preserveCaseOnReplace", true);
    editor.setText("HIT Hit hit\n".repeat(50));
    model.search("hit", { caseSensitive: false });
    target.replaceAll("word");
    assert.equal(editor.getText(), "WORD Word word\n".repeat(50));
    editor.setText("aaaaa");
    model.search("aa");
    target.replaceAll("a");
    assert.equal(editor.getText(), "aaa");
    assert.equal(model.getResultCount(), 1);
    assert.deepEqual(model.markers[0].getBufferRange().serialize(), [
      [0, 0],
      [0, 2],
    ]);
  });

  it("honors a new query started while the shared replacement field changes", () => {
    editor.setText("green red");
    model.search("red");
    const lease = model.getFindOptions().onDidChangeReplacePattern(() => model.search("green"));
    try {
      target.replaceAll("blue");
      assert.equal(editor.getText(), "green red");
      assert.equal(model.getResultCount(), 1);
      assert.equal(model.markers[0].getBufferRange().start.column, 0);
    } finally {
      lease.dispose();
    }
  });

  it("keeps a query started by an edit observer and publishes it once", () => {
    editor.setText("hit other");
    model.search("hit");
    const counts = [];
    model.onDidUpdate((markers) => counts.push(markers.length));
    const lease = buffer.onDidChangeText(() => model.search("other"));
    try {
      target.replaceAll("done");
      assert.equal(editor.getText(), "done other");
      assert.deepEqual(counts, [1]);
      assert.equal(model.markers[0].getBufferRange().start.column, 5);
    } finally {
      lease.dispose();
    }
  });

  it("keeps the previous result if a synchronous plan fails before publication", (t) => {
    editor.setText("hit ".repeat(100));
    model.search("hit");
    const first = model.markers[0];
    t.mock.method(buffer, "setTextInIndependentRanges", () => {
      throw new Error("plan rejected");
    });
    assert.throws(() => target.replaceAll("done"), /plan rejected/);
    assert.equal(editor.getText(), "hit ".repeat(100));
    assert.equal(model.resultsMarkerLayer.getMarkerCount(), 100);
    assert.ok(model.markers[0] === first, "A rejected edit should keep the old markers");
  });

  it("reports failed preparation without removing unchanged highlights", async (t) => {
    editor.setText("hit other hit");
    await model.search("h.t", { useRegex: true });
    const first = model.markers[0];
    const failure = new Error("plan rejected");
    const report = t.mock.fn();
    model.onDidError(report);
    t.mock.method(buffer, "prepareReplaceAllMatches", async () => {
      throw failure;
    });
    await target.replaceAll("done");
    assert.equal(editor.getText(), "hit other hit");
    assert.ok(model.markers[0] === first, "A rejected edit should keep the old markers");
    assert.equal(model.resultsMarkerLayer.getMarkerCount(), 2);
    assert.equal(report.mock.callCount(), 1);
    assert.equal(model.error, failure);
  });

  it("allows replacement in the new tab while an old plan finishes cancelling", async (t) => {
    function holdPlan(buffer) {
      const ready = Promise.withResolvers();
      const release = Promise.withResolvers();
      const prepare = buffer.prepareReplaceAllMatches.bind(buffer);
      t.mock.method(buffer, "prepareReplaceAllMatches", async (...args) => {
        const plan = await prepare(...args);
        ready.resolve();
        await release.promise;
        return plan;
      });
      return { ready: ready.promise, finish: release.resolve };
    }

    editor.setText("hit here");
    await model.search("h.t", { useRegex: true });
    editor.setSelectedBufferRange([
      [0, 0],
      [0, 3],
    ]);
    const selected = model.currentResultMarker;
    assert.ok(selected);
    const other = lumine.workspace.buildTextEditor();
    other.setText("hit there");
    const first = holdPlan(buffer);
    const second = holdPlan(other.getBuffer());
    const cancelled = target.replaceAll("old");
    let active;
    try {
      await first.ready;
      assert.ok(model.currentResultMarker === selected, "Keep the active hit highlighted");
      model.setEditor(other);
      await model.search("hit", { useRegex: false });
      target.replaceAll("word");
      assert.equal(other.getText(), "word there");
      await model.search("w.rd", { useRegex: true });
      active = target.replaceAll("new");
      await second.ready;
      first.finish();
      await cancelled;
      assert.equal(editor.getText(), "hit here");
      assert.equal(model.replacing, true);
      assert.equal(await target.replaceAll("duplicate"), false);
      second.finish();
      await active;
      assert.equal(other.getText(), "new there");
      assert.equal(model.replacing, false);
    } finally {
      first.finish();
      second.finish();
      await Promise.all([cancelled, active]);
      model.setEditor(editor);
      other.destroy();
    }
  });

  for (const change of ["query", "read-only state"]) {
    it(`keeps highlights during preparation and cancels a stale replacement on a change of ${change}`, async (t) => {
      editor.setText("hit other hit");
      await model.search("h.t", { useRegex: true });
      const first = model.markers[0];
      const entered = Promise.withResolvers();
      const finish = Promise.withResolvers();
      const prepare = buffer.prepareReplaceAllMatches.bind(buffer);
      t.mock.method(buffer, "prepareReplaceAllMatches", async (...args) => {
        const plan = await prepare(...args);
        entered.resolve();
        await finish.promise;
        return plan;
      });
      const replacing = target.replaceAll("done");
      try {
        await entered.promise;
        assert.ok(
          model.markers[0] === first && !first.isDestroyed(),
          "The live result must stay visible",
        );
        if (change === "query") model.getFindOptions().set({ findPattern: "other" });
        else editor.setReadOnly(true);
      } finally {
        finish.resolve();
        await replacing;
      }
      assert.equal(editor.getText(), "hit other hit");
      assert.equal(model.error, null);
      assert.equal(model.getResultCount(), change === "query" ? 1 : 2);
      assert.equal(model.replacing, false);
    });
  }

  it("leaves a later query alone when a replacement observer searches the edited buffer", async (t) => {
    editor.setText("hit other hit\n".repeat(1500));
    await model.search("hit");
    const refresh = t.mock.method(model, "recreateMarkers");
    const lease = buffer.onDidChangeText(() => model.search("other"));
    try {
      await target.replaceAll("done");
      await model.searchPromise;
      assert.equal(editor.lineTextForBufferRow(0), "done other done");
      assert.equal(model.getResultCount(), 1500);
      assert.equal(refresh.mock.callCount(), 1);
    } finally {
      lease.dispose();
    }
  });
});
