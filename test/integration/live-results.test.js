const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");

const frame = () => new Promise(requestAnimationFrame);

describe("Live result publication", () => {
  let editor, buffer, view, model, field, control;

  beforeEach(async () => {
    const workspace = lumine.workspace.getElement();
    workspace.style.cssText = "position:fixed;left:0;top:0;width:960px;height:640px";
    globalThis.attachToDOM(workspace);
    editor = await lumine.workspace.open();
    editor.setSoftWrapped(false);
    buffer = editor.getBuffer();
    editor.setText("needlework\n".repeat(1500));
    editor.setCursorBufferPosition([0, 0]);
    buffer.emitDidStopChangingEvent();
    const main = (await lumine.packages.activatePackage("search-panel")).mainModule;
    lumine.config.set("search-panel.liveSearchMinimumCharacters", 3);
    lumine.config.set("search-panel.scrollToResultOnLiveSearch", false);
    control = main.provideSearchControl();
    control.showFind();
    view = main.findView;
    model = main.findModel;
    field = view.findEditor;
    await control.search("", {
      useRegex: false,
      wholeWord: false,
      caseSensitive: true,
      inCurrentSelection: false,
    });
    await frame();
    assert.ok(editor.element.clientHeight > 0 && field.element.hasFocus());
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("search-panel");
  });

  function draft(pattern) {
    field.setText(pattern);
    return view.liveSearch({ typing: true });
  }

  for (const useRegex of [false, true]) {
    it(`reuses a complete ${useRegex ? "regex" : "literal"} result only for the same text and flags`, async (t) => {
      await control.search("", { useRegex });
      const short = useRegex ? "ne.d" : "need";
      const long = short + "le";
      await draft(short);
      const first = model.getOverviewRanges();
      const originalSession = model.sessions[0];
      await draft(long);
      assert.equal(originalSession.signal.aborted, true);
      editor.setScrollTopRow(1210);
      await frame();
      const scan = t.mock.method(
        Object.getPrototypeOf(originalSession),
        useRegex ? "collect" : "scan",
      );
      await draft(short);
      assert.equal(scan.mock.callCount(), 0);
      scan.mock.restore();
      assert.ok(model.getOverviewRanges() === first, "reused complete ranges");
      assert.equal(model.sessions.length, 0);
      assert.ok(!model.searchController.signal.aborted, "new cancellation owner");
      assert.ok(model.markers.some((m) => m.getStartBufferPosition().row === 1210));
      assert.ok(model.markers.every((m) => m.getEndBufferPosition().column === 4));
      await control.search(long, { caseSensitive: false });
      await draft(short);
      assert.ok(model.getOverviewRanges() !== first, "changed flags");
      await draft(long);
      buffer.delete([
        [0, 0],
        [1, 0],
      ]);
      await draft(short);
      assert.equal(model.getResultCount(), 1499);
      await view.findNext();
      assert.equal(editor.getSelectedText(), "need");
    });
  }

  it("reuses exact ranges on tab returns and rejects a background edit, even after undo", async (t) => {
    const pane = lumine.workspace.getActivePane();
    const other = lumine.workspace.buildTextEditor();
    other.setText("needlework\n".repeat(700));
    pane.addItem(other);
    await draft("needle");
    const scan = t.mock.method(buffer, "createSearch");
    pane.activateItem(other);
    assert.equal(model.getResultCount(), 700);
    pane.activateItem(editor);
    assert.equal(model.getResultCount(), 1500);
    assert.equal(scan.mock.callCount(), 0);
    await frame();
    editor.setCursorBufferPosition([1000, 0]);
    await view.findNext();
    assert.equal(editor.getSelectedBufferRange().start.row, 1001);
    assert.equal(model.getCurrentResultIndex(), 1001);
    pane.activateItem(other);
    editor.insertText("changed");
    pane.activateItem(editor);
    assert.equal(model.getResultCount(), 1499);
    assert.equal(scan.mock.callCount(), 1);
    pane.activateItem(other);
    editor.undo();
    pane.activateItem(editor);
    assert.equal(model.getResultCount(), 1500);
    assert.equal(scan.mock.callCount(), 2);
  });

  it("evicts old drafts and never reuses a full-document result inside a selection", async () => {
    await draft("nee");
    const first = model.getOverviewRanges();
    for (const pattern of ["need", "needl", "needle", "needlew"]) await draft(pattern);
    await draft("nee");
    assert.ok(model.getOverviewRanges() !== first, "the oldest query should be gone");
    editor.setSelectedBufferRange([
      [0, 0],
      [2, 0],
    ]);
    await control.search("needle", { inCurrentSelection: true });
    await draft("nee");
    assert.equal(model.getResultCount(), 2);
    await control.search("");
    assert.equal(model.recentRanges.size, 0);
  });

  it("bounds the visible seed query as well as the first typed extension", async (t) => {
    const create = t.mock.method(model, "createMarker");
    await control.search("nee");
    assert.equal(model.getResultCount(), 1500);
    assert.ok(model.markers.length > 0 && create.mock.callCount() < 150);
    const initial = model.markers[0];
    create.mock.resetCalls();
    await draft("need");
    assert.ok(initial === model.markers[0], "the same start keeps its decoration");
    assert.equal(model.markers[0].getBufferRange().end.column, 4);
    assert.equal(model.getResultCount(), 1500);
    assert.equal(create.mock.callCount(), 0);
    await draft("nee");
    assert.equal(initial.getBufferRange().end.column, 3);
    assert.equal(create.mock.callCount(), 0);
    await draft("eed");
    assert.ok(initial.isDestroyed());
    assert.equal(model.markers[0].getBufferRange().start.column, 1);
  });

  for (const regex of [false, true]) {
    it(`keeps 1500 ${regex ? "regex" : "literal"} hits available to commands without mounting them all`, async (t) => {
      await control.search("", { useRegex: regex });
      const create = t.mock.method(model, "createMarker");
      const scan = t.mock.method(buffer, "createSearch");
      await draft(regex ? "ne(d|e)dle" : "needle");
      assert.equal(scan.mock.callCount(), 1);
      assert.equal(model.getResultCount(), 1500);
      assert.ok(model.markers.length > 0 && create.mock.callCount() < 150);
      assert.equal(view.refs.resultCounter.textContent, "1500 found");
      const first = model.markers[0];
      editor.setScrollTopRow(1210);
      await frame();
      await model.refreshViewport();
      assert.ok(first.isDestroyed());
      assert.ok(model.markers.some((marker) => marker.getStartBufferPosition().row === 1210));
      editor.setCursorBufferPosition([1480, 0]);
      await view.findNext();
      assert.equal(editor.getSelectedBufferRange().start.row, 1481);
      assert.equal(editor.getSelectedText(), "needle");
      assert.equal(model.getCurrentResultIndex(), 1481);
      await view.findPrevious();
      assert.equal(editor.getSelectedBufferRange().start.row, 1480);
      view.replaceEditor.setText(regex ? "<$1>" : "changed");
      await view.replaceAll();
      assert.equal(editor.getText(), (regex ? "<e>work\n" : "changedwork\n").repeat(1500));
      editor.undo();
      assert.equal(editor.getText(), "needlework\n".repeat(1500));
    });
  }

  it("uses the complete live index for Select All, including offscreen matches", async () => {
    await draft("needle");
    await view.findAll();
    const ranges = editor.getSelectedBufferRanges();
    assert.equal(ranges.length, 1500);
    assert.equal(ranges.at(-1).end.row, 1499);
    assert.equal(ranges.at(-1).end.column, 6);
  });

  for (const row of [0, 1400]) {
    it(`replaces the manually selected indexed match at row ${row}`, async () => {
      await draft("needle");
      editor.setSelectedBufferRange(
        [
          [row, 0],
          [row, 6],
        ],
        { reversed: row > 0, autoscroll: false },
      );
      assert.equal(model.getCurrentResultIndex(), row);
      assert.equal(view.refs.resultCounter.textContent, `${row + 1} of 1500`);
      view.replaceEditor.setText("hand");
      await view.replaceCurrent();
      assert.equal(editor.lineTextForBufferRow(row), "handwork");
      assert.equal(editor.lineTextForBufferRow(row + 1), "needlework");
    });
  }

  it("navigates the exact index without launching new worker searches", async (t) => {
    await control.search("", { useRegex: true });
    await draft("ne.d");
    const seek = t.mock.method(model.sessions[0], "findNear");
    editor.setCursorBufferPosition([0, 0]);
    await view.findPrevious();
    assert.equal(model.getCurrentResultIndex(), 1499);
    await view.findNext();
    assert.equal(model.getCurrentResultIndex(), 0);
    assert.equal(seek.mock.callCount(), 0);
  });

  it("keeps the previous picture through incomplete regex syntax and replaces it atomically", async (t) => {
    await control.search("", { useRegex: true });
    await draft("ne.d");
    const first = model.markers[0];
    const sizes = [];
    const layer = model.resultsMarkerLayer;
    const observe = layer.onDidUpdate(() => sizes.push(layer.getMarkerCount()));
    t.after(() => observe.dispose());
    const errors = t.mock.fn();
    model.onDidError(errors);
    field.setText("ne.d(");
    await frame();
    assert.equal(model.error, null);
    assert.equal(errors.mock.callCount(), 0);
    assert.equal(view.refs.resultCounter.textContent, "1500 found");
    assert.ok(first === model.markers[0] && !first.isDestroyed());
    const ready = draft("ne.d(le)");
    assert.ok(first === model.markers[0] && !first.isDestroyed());
    assert.equal(view.element.ariaBusy, "true");
    await ready;
    assert.equal(view.element.ariaBusy, "false");
    assert.ok(first === model.markers[0], "a completed regex can extend the existing marker");
    assert.equal(model.markers[0].getBufferRange().end.column, 6);
    assert.equal(model.getResultCount(), 1500);
    assert.ok(sizes.length === 1 && sizes[0] > 0);
    field.setText("ne.d(");
    await frame();
    field.getBuffer().emitDidStopChangingEvent();
    assert.equal(errors.mock.callCount(), 1);
    assert.ok(view.refs.descriptionLabel.classList.contains("text-error"));
    assert.equal(layer.getMarkerCount(), 0);
  });

  it("ignores an obsolete worker reply even before the next draft is scheduled", async (t) => {
    await control.search("", { useRegex: true });
    await draft("ne.d");
    const gate = Promise.withResolvers();
    const source = buffer.createSearch.bind(buffer);
    let signal;
    const create = t.mock.method(buffer, "createSearch", (regex, options) => {
      signal = options.signal;
      const session = source(regex, options);
      session.collect = () => gate.promise;
      return session;
    });
    const pending = draft("ne.dl");
    create.mock.restore();
    field.setText("ne.dle");
    assert.equal(signal.aborted, true);
    gate.resolve({ count: 0, ranges: [] });
    await pending;
    assert.equal(model.getResultCount(), 1500);
    assert.ok(!view.element.classList.contains("has-no-results"));
    await conditionPromise(
      () => model.getFindOptions().findPattern === "ne.dle",
      "the newer regex",
    );
    assert.equal(model.markers[0].getBufferRange().end.column, 6);
  });

  for (const action of ["hide", "edit", "unload"]) {
    it(`retires a pending regex on ${action} and discards late failures`, async (t) => {
      await control.search("", { useRegex: true });
      await draft("ne.d");
      const gate = Promise.withResolvers();
      const source = buffer.createSearch.bind(buffer);
      let signal;
      const create = t.mock.method(buffer, "createSearch", (regex, options) => {
        signal = options.signal;
        const session = source(regex, options);
        session.collect = () => gate.promise;
        return session;
      });
      const pending = draft("ne.dle");
      create.mock.restore();
      if (action === "hide") control.hideFind();
      if (action === "edit") editor.setText("needlework\n".repeat(900));
      if (action === "unload") await lumine.packages.deactivatePackage("search-panel");
      assert.ok(signal.aborted);
      gate.reject(new Error("obsolete"));
      await pending;
      assert.equal(model.error, null);
      if (action === "edit") {
        await conditionPromise(
          () => model.getFindOptions().findPattern === "ne.dle",
          "the edited document",
        );
        assert.equal(model.getResultCount(), 900);
      } else if (action === "hide") {
        assert.equal(view.element.ariaBusy, "false");
        assert.equal(model.getFindOptions().findPattern, "ne.d");
      }
    });
  }

  it("uses the collected prefix on a large result and seeks beyond it on demand", async (t) => {
    editor.setText("needlework\n".repeat(30000));
    editor.setCursorBufferPosition([0, 0]);
    buffer.emitDidStopChangingEvent();
    await control.search("", { useRegex: true });
    await frame();
    const lookup = t.mock.method(model, "viewportHits");
    await draft("ne.d");
    assert.equal(model.getResultCount(), 30000);
    assert.equal(lookup.mock.callCount(), 0);
    assert.ok(model.markers.length > 0);
    editor.setScrollTopRow(24000);
    await frame();
    await draft("ne.dle");
    assert.equal(model.getResultCount(), 30000);
    assert.ok(model.markers.some((m) => m.getStartBufferPosition().row === 24000));
    assert.ok(model.markers.every((m) => m.getEndBufferPosition().column === 6));
    const session = model.sessions[0];
    const seek = t.mock.method(Object.getPrototypeOf(session), "findNear");
    const replay = t.mock.method(Object.getPrototypeOf(session), "matches");
    editor.setScrollTopRow(26000);
    await frame();
    await model.refreshViewport();
    assert.equal(seek.mock.callCount(), 0);
    if (session.indexedMatches?.(26000 * 11, 26001 * 11, 2)) {
      assert.equal(replay.mock.callCount(), 0);
    } else {
      assert.ok(replay.mock.calls.at(-1).arguments[0] > 24000 * 11);
    }
    assert.ok(model.markers.some((m) => m.getStartBufferPosition().row === 26000));
    replay.mock.resetCalls();
    editor.setScrollTopRow(300);
    await frame();
    await model.refreshViewport();
    assert.equal(replay.mock.callCount(), 0);
    assert.equal(model.getResultCount(), 30000);
    assert.ok(model.markers.some((m) => m.getStartBufferPosition().row === 300));
  });

  it("keeps a bounded deep replay through scroll reversal and drops it on the next query", async (t) => {
    editor.setText("needlework\n".repeat(40000));
    editor.setCursorBufferPosition([0, 0]);
    buffer.emitDidStopChangingEvent();
    await control.search("", { useRegex: true });
    editor.setScrollTopRow(24000);
    await frame();
    await draft("ne.d");
    const seek = t.mock.method(model, "viewportHits");
    for (const row of [24020, 24100, 24210, 24100, 24000]) {
      editor.setScrollTopRow(row);
      await frame();
      await model.refreshViewport();
      assert.ok(model.markers.some((m) => m.getStartBufferPosition().row === row));
      assert.equal(model.getResultCount(), 40000);
    }
    assert.equal(seek.mock.callCount(), 0);
    await draft("ne.dle");
    assert.ok(seek.mock.callCount() > 0);
    assert.ok(model.markers.every((m) => m.getEndBufferPosition().column === 6));
    seek.mock.resetCalls();
    editor.setScrollTopRow(28000);
    await frame();
    await model.refreshViewport();
    assert.ok(seek.mock.callCount() > 0);
    assert.ok(model.markers.some((m) => m.getStartBufferPosition().row === 28000));
  });

  it("replays multiline matches at a checkpoint including the closed top edge", async () => {
    editor.setText("abc\ndef\n".repeat(3600));
    buffer.emitDidStopChangingEvent();
    await control.search("", { useRegex: true });
    await draft("a.c\\ndef");
    const signal = new AbortController().signal;
    const start = 3072 * 8;
    const inside = await model.viewportHits(start + 4, start + 8, signal);
    assert.deepEqual(
      [...inside],
      [
        [start, start + 7],
        [start + 8, start + 15],
      ],
    );
    const edge = await model.viewportHits(start + 7, start + 7, signal);
    assert.deepEqual([...edge], [[start, start + 7]]);
    const gap = await model.viewportHits(start - 1, start, signal);
    assert.deepEqual(
      [...gap],
      [
        [start - 8, start - 1],
        [start, start + 7],
      ],
    );
  });
});
