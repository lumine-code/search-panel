const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const { EditorSearchTarget, AdapterSearchTarget } = require("../../lib/search-target");
const BufferSearch = require("../../lib/buffer-search");
const FindOptions = require("../../lib/find-options");

describe("buffer result navigation scrolling", () => {
  let editor, model, target, subscription, scrollRequests;

  beforeEach(() => {
    editor = lumine.workspace.buildTextEditor();
    editor.setText("one\nsecond\none");
    editor.setCursorBufferPosition([0, 0], { autoscroll: false });
    model = new BufferSearch(new FindOptions());
    model.setEditor(editor);
    model.search("one", { useRegex: false, caseSensitive: false, inCurrentSelection: false });
    target = new EditorSearchTarget(model);
    scrollRequests = [];
    subscription = editor.onDidRequestAutoscroll((request) => scrollRequests.push(request));
  });

  afterEach(() => {
    subscription.dispose();
    model.destroy();
    editor.destroy();
  });

  it("uses live shared zone settings for explicit next and previous results", () => {
    lumine.config.set("editor.scrollZone", [15, 65]);
    target.selectNext();
    assert.deepEqual(editor.getSelectedBufferRange().serialize(), [
      [2, 0],
      [2, 3],
    ]);
    assert.deepEqual(
      scrollRequests.map((request) => request.options.mode),
      [[15, 65]],
    );

    lumine.config.set("editor.scrollZone", [30]);
    target.selectPrevious();
    assert.equal(editor.getSelectedBufferRange().start.row, 0);
    assert.deepEqual(scrollRequests.at(-1).options.mode, [30, 30]);
  });

  it("reveals a live search result with nearest visibility", () => {
    lumine.config.set("editor.scrollZone", [25]);
    target.selectFirstFromCursor({ mode: "nearest" });
    assert.equal(editor.getSelectedText(), "one");
    assert.deepEqual(
      scrollRequests.map((request) => request.options.mode),
      [[0, 100]],
    );
  });

  for (const large of [false, true]) {
    it(`visits adjacent results in each direction without repeating zero-width hits (${large ? "session" : "markers"})`, async () => {
      editor.setText("aaaaaa\n" + (large ? "tail\n".repeat(30000) : ""));
      await model.search("aa");
      for (const reversed of [false, true]) {
        editor.setSelectedBufferRange(
          [
            [0, 2],
            [0, 4],
          ],
          { reversed },
        );
        await target.selectPrevious();
        assert.deepEqual(editor.getSelectedBufferRange().serialize(), [
          [0, 0],
          [0, 2],
        ]);
        editor.setSelectedBufferRange(
          [
            [0, 2],
            [0, 4],
          ],
          { reversed },
        );
        await target.selectNext();
        assert.deepEqual(editor.getSelectedBufferRange().serialize(), [
          [0, 4],
          [0, 6],
        ]);
      }
      await model.search("(?=a)", { useRegex: true });
      editor.setCursorBufferPosition([0, 2]);
      await target.selectPrevious();
      assert.equal(editor.getCursorBufferPosition().column, 1);
      await target.selectNext();
      assert.equal(editor.getCursorBufferPosition().column, 2);
    });
  }

  it("limits the marker reads for repeated navigation in a dense result", async (t) => {
    editor.setText("one ".repeat(1500));
    await model.search("one");
    const prototype = Object.getPrototypeOf(model.markers[0].bufferMarker);
    const before = t.mock.method(prototype, "getEndPosition");
    const after = t.mock.method(prototype, "getStartPosition");
    editor.setCursorBufferPosition([0, 3200]);
    before.mock.resetCalls();
    after.mock.resetCalls();
    assert.equal(target._indexAfterCursor().index, 801);
    assert.equal(target._indexBeforeCursor().index, 799);
    assert.ok(before.mock.callCount() + after.mock.callCount() < 30);
  });

  it("keeps a newer cursor position when a delayed result is ready", async (t) => {
    editor.setText("one two\n".repeat(20000));
    editor.setCursorBufferPosition([0, 0]);
    await model.search("one");
    const session = model.sessions[0];
    const find = session.findNear.bind(session);
    const entered = Promise.withResolvers();
    const finish = Promise.withResolvers();
    t.mock.method(session, "findNear", async (...args) => {
      const match = await find(...args);
      entered.resolve();
      await finish.promise;
      return match;
    });
    const request = target.selectNext();
    try {
      await entered.promise;
      editor.setCursorBufferPosition([30, 2]);
    } finally {
      finish.resolve();
    }
    assert.equal((await request).found, false);
    assert.deepEqual(editor.getCursorBufferPosition().serialize(), [30, 2]);
  });

  it("selects all results while revealing one destination once", () => {
    lumine.config.set("editor.scrollZone", [10, 70]);
    target.selectAll();
    assert.equal(editor.getSelectedBufferRanges().length, 2);
    assert.deepEqual(
      scrollRequests.map((request) => request.options.mode),
      [[10, 70]],
    );
  });

  it("keeps unscoped navigation and selection checks free of range snapshots", (t) => {
    const read = t.mock.method(editor, "getSelectedBufferRanges");
    target.selectNext();
    editor.addCursorAtBufferPosition([1, 0]);
    assert.equal(target.isSelectionEmpty(), false);
    assert.equal(target.hasSelectionMatchingResult(), true);
    assert.equal(read.mock.callCount(), 0);
    assert.equal(model.resultSelections, null);
  });

  it("leaves selection state to the adapter for non-editor searches", () => {
    const target = new AdapterSearchTarget(
      { isSelectionEmpty: () => false, hasSelectionMatchingResult: () => true },
      new FindOptions(),
    );
    assert.equal(target.isSelectionEmpty(), false);
    assert.equal(target.hasSelectionMatchingResult(), true);
  });

  it("refreshes an adapter when a shared option changed before searching the same text", (t) => {
    const options = new FindOptions();
    const search = t.mock.fn();
    const adapter = new AdapterSearchTarget({ search }, options);
    adapter.search("word");
    options.set({ caseSensitive: !options.caseSensitive });
    adapter.search("word");
    assert.equal(search.mock.callCount(), 2);
    options.set({ replacePattern: "updated" });
    adapter.search("word");
    assert.equal(search.mock.callCount(), 2);
  });

  it("preserves navigation modes through a custom adapter and its live-search fallback", () => {
    const adapterTarget = new AdapterSearchTarget(
      {
        selectNext: (options) => target.selectNext(options),
        selectPrevious: (options) => target.selectPrevious(options),
        selectAll: (options) => target.selectAll(options),
      },
      new FindOptions(),
    );
    lumine.config.set("editor.scrollZone", [15, 65]);

    adapterTarget.selectFirstFromCursor({ mode: "nearest" });
    assert.equal(editor.getSelectedBufferRange().start.row, 2);
    assert.deepEqual(scrollRequests.at(-1).options.mode, [0, 100]);

    adapterTarget.selectPrevious({ mode: "zone" });
    assert.equal(editor.getSelectedBufferRange().start.row, 0);
    assert.deepEqual(scrollRequests.at(-1).options.mode, [15, 65]);

    adapterTarget.selectAll({ mode: "zone" });
    assert.equal(editor.getSelectedBufferRanges().length, 2);
    assert.deepEqual(scrollRequests.at(-1).options.mode, [15, 65]);
  });
  it("supports asynchronous adapters and counts beyond array-length limits", async () => {
    let update;
    const failure = new Error("replacement failed");
    const adapterTarget = new AdapterSearchTarget(
      {
        canReplace: true,
        getResultCount: () => 2 ** 33,
        isPending: () => true,
        onDidUpdate(callback) {
          update = callback;
          return { dispose() {} };
        },
        selectNext: async () => ({ found: true, wrapped: null }),
        replaceAll: () => Promise.reject(failure),
      },
      new FindOptions(),
    );
    let seen;
    adapterTarget.onDidUpdate((count) => {
      seen = count;
    });
    update();
    assert.equal(seen, 2 ** 33);
    assert.equal(adapterTarget.isPending(), true);
    assert.deepEqual(await adapterTarget.selectNext(), { found: true, wrapped: null });
    let reported;
    adapterTarget.onDidError((error) => {
      reported = error;
    });
    await assert.rejects(
      adapterTarget.replaceAll("x"),
      (
        (expected) => (error) =>
          isDeepStrictEqual(error, expected)
      )(failure),
    );
    assert.equal(reported, failure);
  });
});
