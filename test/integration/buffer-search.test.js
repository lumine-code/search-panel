const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const FindOptions = require("../../lib/find-options");
const BufferSearch = require("../../lib/buffer-search");

describe("BufferSearch", () => {
  let editor, model, markersListener;

  beforeEach((testContext) => {
    for (const key of ["useRegex", "caseSensitive", "wholeWord", "inCurrentSelection"]) {
      lumine.config.set(`search-panel.${key}`, false);
    }

    editor = lumine.workspace.buildTextEditor();
    editor.setText("one two One\none oneone\ntwo one\n");

    model = new BufferSearch(new FindOptions());
    model.setEditor(editor);

    markersListener = testContext.mock.fn();
    model.onDidUpdate(markersListener);
  });

  afterEach(() => model.destroy());

  it("replaces many matches on the same row in one layout update and one undo", (testContext) => {
    const source = "one gap ".repeat(100);
    editor.setText(source);
    editor.getBuffer().clearUndoStack();
    model.search("one");
    const layout = testContext.mock.method(editor.getBuffer(), "updateDisplayLayersForChange");
    model.replace(model.markers.slice(), "replacement");
    assert.equal(editor.getText(), "replacement gap ".repeat(100));
    assert.equal(model.markers.length, 0);
    assert.equal(layout.mock.callCount(), 1);
    editor.undo();
    assert.equal(editor.getText(), source);
    editor.redo();
    assert.equal(editor.getText(), "replacement gap ".repeat(100));
  });

  it("keeps read-only text and result markers when replacement is refused", () => {
    editor.setText("one ".repeat(100));
    model.search("one");
    editor.setReadOnly(true);
    model.replace(model.markers.slice(), "other");
    assert.equal(editor.getText(), "one ".repeat(100));
    assert.equal(model.markers.length, 100);
  });

  it("marks every occurrence of the pattern and emits did-update", () => {
    model.search("one");
    // "one" (case-insensitive default): line0 col0, line0 col8 (One),
    // line1 col0, line1 col4, line1 col7, line2 col4 => 6 matches.
    assert.equal(model.markers.length, 6);
    assert.ok(markersListener.mock.callCount() > 0);
  });

  it("clears markers when the pattern is emptied", () => {
    model.search("one");
    assert.ok(model.markers.length > 0);
    model.search("");
    assert.equal(model.markers.length, 0);
  });

  it("replaces only the current document query after a project search changes the shared options", async (t) => {
    const ResultsModel = require("../../lib/results-model");
    const { EditorSearchTarget } = require("../../lib/search-target");
    const project = new ResultsModel(model.getFindOptions());
    t.after(() => project.destroy());
    t.mock.method(lumine.workspace, "scan", async () => {});
    await model.search("one");
    await project.search("two", "", "");
    await model.search("two");
    await new EditorSearchTarget(model).replaceAll("updated");
    assert.equal(editor.getText(), "one updated One\none oneone\nupdated one\n");
  });

  it("keeps an idle search out of pointer selection and delayed edit processing", (t) => {
    const changed = t.mock.fn();
    model.onDidChangeCurrentResult(changed);
    const find = t.mock.method(model, "findMarker");
    const changes = t.mock.fn(() => []);
    editor.selectRight();
    model.bufferStoppedChanging({
      get changes() {
        return changes();
      },
    });
    assert.equal(find.mock.callCount(), 0);
    assert.equal(changed.mock.callCount(), 0);
    assert.equal(markersListener.mock.callCount(), 0);
    assert.equal(changes.mock.callCount(), 0);
  });

  it("publishes a current result change only when entering or leaving a match", (t) => {
    model.search("two");
    const changed = t.mock.fn();
    model.onDidChangeCurrentResult(changed);
    editor.setSelectedBufferRange([
      [0, 0],
      [0, 1],
    ]);
    editor.setSelectedBufferRange([
      [0, 4],
      [0, 7],
    ]);
    editor.setSelectedBufferRange([
      [0, 4],
      [0, 8],
    ]);
    editor.setSelectedBufferRange([
      [0, 4],
      [0, 9],
    ]);
    assert.deepEqual(globalThis.callArgs(changed), [[model.markers[0]], [null]]);
  });

  it("switches dense short documents to a session without publishing throwaway markers", async (t) => {
    editor.setText("hit ".repeat(3000));
    const create = t.mock.method(model, "createMarker");
    const search = model.search("hit");
    assert.equal(model.asyncSearch, true);
    assert.equal(create.mock.callCount(), 0);
    await search;
    assert.equal(model.getResultCount(), 3000);
  });

  for (const [pattern, text, insertAt, inserted, expected] of [
    ["aa", "aaaaaa", 0, "a", [0, 2, 4]],
    ["a(?=bc)", "abc abc abc", 3, " ", [0, 5, 9]],
    ["(?<=ab)c", "abc abc abc", 3, " ", [2, 7, 11]],
  ]) {
    it(`preserves the full search context of ${pattern} after a local edit`, async () => {
      const buffer = editor.getBuffer();
      editor.setText(text);
      buffer.clearUndoStack();
      buffer.emitDidStopChangingEvent();
      model.search(pattern, { useRegex: pattern !== "aa" });
      buffer.insert([0, insertAt], inserted);
      buffer.emitDidStopChangingEvent();
      assert.deepEqual(
        model.markers.map((marker) => marker.getStartBufferPosition().column),
        expected,
      );
      editor.undo();
      buffer.emitDidStopChangingEvent();
      const expectedOriginal = [...text.matchAll(new RegExp(pattern, "g"))].map((hit) => hit.index);
      assert.deepEqual(
        model.markers.map((marker) => marker.getStartBufferPosition().column),
        expectedOriginal,
      );
    });
  }

  it("retains unchanged search markers and skips a second scan for an already searched edit", async (t) => {
    const buffer = editor.getBuffer();
    buffer.emitDidStopChangingEvent();
    await model.search("one");
    const previous = model.markers.slice();
    editor.getBuffer().insert([0, 4], "test ");
    const scan = t.mock.method(buffer, "createSearch");
    buffer.emitDidStopChangingEvent();
    assert.equal(model.markers.length, previous.length);
    assert.ok(model.markers.every((marker, index) => marker === previous[index]));
    assert.equal(scan.mock.callCount(), 1);
    await model.search("one");
    assert.equal(scan.mock.callCount(), 1);
  });

  it("updates the current result once when a multi-selection moves", (testContext) => {
    model.search("one");
    editor.setSelectedBufferRanges([
      [
        [0, 0],
        [0, 0],
      ],
      [
        [1, 0],
        [1, 0],
      ],
      [
        [2, 0],
        [2, 0],
      ],
    ]);
    const findMarker = testContext.mock.method(model, "findMarker");

    editor.selectRight();

    assert.equal(findMarker.mock.callCount(), 1);
  });

  describe("the case-sensitive option", () => {
    it("matches any case when disabled", () => {
      model.search("one", { caseSensitive: false });
      assert.equal(model.markers.length, 6);
    });

    it("matches exact case when enabled", () => {
      model.search("One", { caseSensitive: true });
      assert.equal(model.markers.length, 1);
    });
  });

  describe("the whole-word option", () => {
    it("only matches standalone words when enabled", () => {
      // Without whole-word "one" matches inside "oneone"; with it, that is excluded.
      model.search("one", { wholeWord: false, caseSensitive: true });
      const loose = model.markers.length;
      model.search("one", { wholeWord: true, caseSensitive: true });
      assert.ok(model.markers.length < loose);
      // Standalone lowercase "one": line0 col0, line1 col0, line2 col4 => 3.
      assert.equal(model.markers.length, 3);
    });
  });

  describe("the regex option", () => {
    it("interprets the pattern as a regular expression when enabled", () => {
      model.search("o.e", { useRegex: true, caseSensitive: true });
      // matches every lowercase "one" occurrence including inside "oneone".
      assert.equal(model.markers.length, 5);
    });

    it("treats the pattern literally when disabled", () => {
      model.search("o.e", { useRegex: false });
      assert.equal(model.markers.length, 0);
    });
  });

  describe("the in-current-selection option", () => {
    it("keeps a restored result selection in its original scope without rebuilding the list", (testContext) => {
      const { EditorSearchTarget } = require("../../lib/search-target");
      const target = new EditorSearchTarget(model);
      editor.setSelectedBufferRange([
        [0, 0],
        [0, 11],
      ]);
      model.search("one", { inCurrentSelection: true });
      target.selectFirstFromCursor();
      const result = editor.getSelectedBufferRange();
      editor.setSelectedBufferRange([
        [0, 0],
        [0, 7],
      ]);
      editor.setSelectedBufferRange(result, { reversed: true });
      const read = testContext.mock.method(editor, "getSelectedBufferRanges");
      const matches = testContext.mock.method(editor, "hasSelectedBufferRanges");
      assert.equal(model.updateSearchScope(), false);
      assert.deepEqual(globalThis.callArgs(matches), [[[result]]]);
      assert.equal(read.mock.callCount(), 0);
      assert.deepEqual(
        model.getSearchRanges().map((range) => range.serialize()),
        [
          [
            [0, 0],
            [0, 11],
          ],
        ],
      );
      assert.equal(model.getResultCount(), 2);
    });

    it("marks a changed selection scope once per batch of cursor movements", (testContext) => {
      editor.setSelectedBufferRanges([
        [
          [0, 0],
          [0, 0],
        ],
        [
          [1, 0],
          [1, 0],
        ],
        [
          [2, 0],
          [2, 0],
        ],
      ]);
      model.search("one", { inCurrentSelection: true });
      const check = testContext.mock.method(editor, "hasNonEmptySelection");
      const read = testContext.mock.method(editor, "getSelectedBufferRanges");
      editor.selectRight();
      assert.equal(check.mock.callCount(), 1);
      assert.equal(read.mock.callCount(), 0);
      model.search("one");
      assert.equal(model.getResultCount(), 0);
      assert.equal(model.getSearchRanges().length, 3);
    });

    it("only searches within the selected ranges", () => {
      editor.setSelectedBufferRange([
        [0, 0],
        [0, 11],
      ]);
      model.search("one", { inCurrentSelection: true, caseSensitive: true });
      // Only the first line is selected -> single lowercase "one".
      assert.equal(model.markers.length, 1);
    });
  });

  describe("the project discovery options", () => {
    it("defaults to core ignored names and the core VCS ignore preference", () => {
      const originalValue = lumine.config.get("core.excludeVcsIgnoredPaths");

      try {
        lumine.config.set("core.excludeVcsIgnoredPaths", true);
        assert.equal(new FindOptions().useCoreIgnoredNames, true);
        assert.equal(new FindOptions().excludeVcsIgnoredPaths, true);

        lumine.config.set("core.excludeVcsIgnoredPaths", false);
        assert.equal(new FindOptions().excludeVcsIgnoredPaths, false);
      } finally {
        lumine.config.set("core.excludeVcsIgnoredPaths", originalValue);
      }
    });
  });

  describe("replace", () => {
    it("replaces the given markers and shrinks the marker set", () => {
      model.search("one", { caseSensitive: true });
      const before = model.markers.length;
      const [first] = model.markers;
      model.replace([first], "X");
      assert.equal(model.markers.length, before - 1);
      assert.ok(editor.getText().includes("X"));
    });

    it("replaces every marker when passed the full set", () => {
      model.search("two", { caseSensitive: true });
      model.replace(model.markers.slice(), "2");
      assert.equal(model.markers.length, 0);
      assert.ok(!editor.getText().includes("two"));
    });
  });

  it("preserves lookbehind and capture context when replacing a current small-buffer match", async () => {
    const { EditorSearchTarget } = require("../../lib/search-target");
    editor.setText("prefix-one prefix-two");
    model.search("(?<=prefix-)(one|two)", { useRegex: true, caseSensitive: true });
    const target = new EditorSearchTarget(model);
    await target.replaceCurrentMatch("[$1]");
    assert.equal(editor.getText(), "prefix-[one] prefix-two");
    await model.search("(?<=prefix-)(two)");
    await target.replaceAll("[$1]");
    assert.equal(editor.getText(), "prefix-[one] prefix-[two]");
  });

  describe("large-document sessions", () => {
    beforeEach(() => editor.setText("one two\n".repeat(20000)));

    it("keeps queued navigation when a delayed edit notification describes the searched revision", async () => {
      await model.search("one");
      const move = model.selectMatch("next");
      model.bufferStoppedChanging({ changes: [] });
      assert.equal((await move).found, true);
      assert.equal(editor.getSelectedText(), "one");
      assert.equal(model.getResultCount(), 20000);
    });

    it("keeps a query started by an edit observer before the consolidated change event", async () => {
      const buffer = editor.getBuffer();
      let move;
      const lease = buffer.onDidApplyChanges(() => {
        model.search("two");
        move = model.selectMatch("next");
      });
      try {
        buffer.insert([0, 0], "two ");
      } finally {
        lease.dispose();
      }
      await model.bufferStoppedChanging({ changes: [] });
      assert.equal((await move).found, true);
      assert.equal(editor.getSelectedText(), "two");
      assert.equal(model.pending, false);
      assert.equal(model.getResultCount(), 20001);
    });

    it("keeps a replacement in the newly selected scope when the edit notification arrives late", async () => {
      editor.setSelectedBufferRange([
        [0, 0],
        [0, 3],
      ]);
      await model.search("one", { inCurrentSelection: true });
      editor.setSelectedBufferRange([
        [1, 0],
        [1, 3],
      ]);
      await model.search("one");
      const replacing = model.replaceAllMatches("found");
      model.bufferStoppedChanging({ changes: [] });
      await replacing;
      assert.equal(editor.lineTextForBufferRow(0), "one two");
      assert.equal(editor.lineTextForBufferRow(1), "found two");
      assert.equal(editor.lineTextForBufferRow(2), "one two");
      assert.equal(model.pending, false);
      assert.equal(model.getResultCount(), 0);
    });

    it("keeps overlapping viewport markers and replaces only the rows entering view", async (testContext) => {
      let row = 120;
      testContext.mock.method(editor, "getFirstVisibleScreenRow", () => row);
      testContext.mock.method(editor, "getLastVisibleScreenRow", () => row + 10);
      await model.search("one");
      await model.refreshViewport();
      const previous = model.markers.slice();
      assert.ok(previous.length > 10);
      const create = testContext.mock.method(model, "createMarker");
      markersListener.mock.resetCalls();
      await model.refreshViewport();
      assert.equal(create.mock.callCount(), 0);
      assert.equal(markersListener.mock.callCount(), 0);
      row++;
      await model.refreshViewport();
      assert.equal(create.mock.callCount(), 1);
      assert.equal(previous[0].isDestroyed(), true);
      assert.equal(model.markers[0], previous[1]);
      assert.equal(markersListener.mock.callCount(), 1);
    });

    it("visits only relevant search scopes and keeps global result ordinals", async (testContext) => {
      const scopes = Array.from({ length: 60 }, (_, i) => [
        [100 * i, 0],
        [100 * i, 7],
      ]);
      editor.setSelectedBufferRanges(scopes);
      testContext.mock.method(editor, "getFirstVisibleScreenRow", () => 3200);
      testContext.mock.method(editor, "getLastVisibleScreenRow", () => 3210);
      await model.search("one", { inCurrentSelection: true });
      assert.equal(model.getResultCount(), 60);
      const tasks = model.sessions.map((session) => testContext.mock.method(session, "withSignal"));
      await model.refreshViewport();
      assert.equal(tasks.filter((task) => task.mock.callCount() > 0).length, 1);
      assert.deepEqual(
        model.markers.map((marker) => marker.getBufferRange().start.row),
        [3200],
      );
      const seeks = model.sessions.map((session) => testContext.mock.method(session, "findNear"));
      editor.setCursorBufferPosition([3199, 0]);
      await model.selectMatch("next");
      assert.equal(model.getCurrentResultIndex(), 32);
      assert.equal(seeks.filter((seek) => seek.mock.callCount() > 0).length, 1);
      editor.setCursorBufferPosition([3250, 0]);
      await model.selectMatch("previous");
      assert.equal(model.getCurrentResultIndex(), 32);
      assert.equal(seeks.filter((seek) => seek.mock.callCount() > 0).length, 1);
    });

    it("does not start a second scan when the nearest result is below the viewport", async (testContext) => {
      editor.setText("row\n".repeat(40000) + "target");
      testContext.mock.method(editor, "getFirstVisibleScreenRow", () => 0);
      testContext.mock.method(editor, "getLastVisibleScreenRow", () => 10);
      await model.search("targe[t]", { useRegex: true });
      assert.equal(model.getResultCount(), 1);
      const task = model.sessions[0].withSignal(new AbortController().signal);
      testContext.mock.method(model.sessions[0], "withSignal", () => task);
      const replay = testContext.mock.method(task, "matches");
      await model.refreshViewport();
      assert.equal(model.error, null);
      assert.equal(model.markers.length, 0);
      assert.equal(replay.mock.callCount(), 0);
    });

    it("keeps the replacement query's offsets when a listener searches during publication", async () => {
      editor.setSelectedBufferRanges([
        [
          [0, 0],
          [0, 7],
        ],
        [
          [10, 0],
          [10, 7],
        ],
      ]);
      let replacement;
      const lease = model.onDidUpdate(() => {
        lease.dispose();
        replacement = model.search("two");
      });
      await model.search("one", { inCurrentSelection: true });
      assert.equal(model.searchPromise, replacement);
      assert.equal(model.getResultCount(), 2);
      editor.setCursorBufferPosition([9, 0]);
      await model.selectMatch("next");
      assert.equal(editor.getSelectedText(), "two");
      assert.equal(model.getCurrentResultIndex(), 1);
    });

    it("ignores a late failure from a superseded viewport without cancelling the query", async (testContext) => {
      testContext.mock.method(editor, "getFirstVisibleScreenRow", () => 0);
      testContext.mock.method(editor, "getLastVisibleScreenRow", () => 20);
      await model.search("one");
      const pending = Promise.withResolvers();
      const task = testContext.mock.method(
        model.sessions[0],
        "withSignal",
        globalThis.mockResult.value({
          findNear: () => pending.promise,
        }),
      );
      const obsolete = model.refreshViewport();
      assert.equal(task.mock.callCount(), 1);
      task.mock.restore();
      await model.refreshViewport();
      pending.reject(new Error("obsolete viewport"));
      await obsolete;
      assert.equal(model.error, null);
      assert.equal(model.getResultCount(), 20000);
      assert.equal(model.searchController.signal.aborted, false);
    });

    it("keeps the query live while the editor is waiting for its first measurement", async (testContext) => {
      const getFirstVisibleScreenRowResult = NaN;
      const top = testContext.mock.method(
        editor,
        "getFirstVisibleScreenRow",
        () => getFirstVisibleScreenRowResult,
      );
      const getLastVisibleScreenRowResult = NaN;
      const bottom = testContext.mock.method(
        editor,
        "getLastVisibleScreenRow",
        () => getLastVisibleScreenRowResult,
      );
      await model.search("one");
      await model.refreshViewport();
      assert.equal(model.error, null);
      assert.equal(model.getResultCount(), 20000);
      top.mock.mockImplementation(() => 10);
      bottom.mock.mockImplementation(() => 15);
      await model.refreshViewport();
      assert.ok(model.markers.length > 0);
    });

    it("counts every result while bounding markers and navigates beyond the presentation limit", async () => {
      await model.search("one", { caseSensitive: true });
      assert.equal(model.getResultCount(), 20000);
      assert.equal(model.pending, false);
      assert.ok(model.markers.length <= 2001);
      editor.setCursorBufferPosition([19000, 0]);
      const result = await model.selectMatch("next");
      assert.equal(result.found, true);
      assert.deepEqual(editor.getSelectedBufferRange().serialize(), [
        [19001, 0],
        [19001, 3],
      ]);
      assert.equal(model.getCurrentResultIndex(), 19001);
      await model.refreshViewport();
      assert.ok(model.markers.length <= 2001);
    });

    it("serializes queued navigation against the selection left by the preceding command", async () => {
      await model.search("one");
      editor.setCursorBufferPosition([0, 0]);
      await Promise.all([
        model.selectMatch("next"),
        model.selectMatch("next"),
        model.selectMatch("next"),
      ]);
      assert.deepEqual(editor.getSelectedBufferRange().serialize(), [
        [3, 0],
        [3, 3],
      ]);
    });

    it("decorates a multiline match that starts above the viewport and ends inside it", async (testContext) => {
      const needle = "start\n" + "middle\n".repeat(30) + "end";
      editor.setText("x\n".repeat(90) + needle + "\n" + "tail\n".repeat(30000));
      testContext.mock.method(editor, "getFirstVisibleScreenRow", () => 120);
      testContext.mock.method(editor, "getLastVisibleScreenRow", () => 130);
      await model.search(needle, { caseSensitive: true });
      await model.refreshViewport();
      assert.equal(model.getResultCount(), 1);
      assert.equal(model.markers.length, 1);
      assert.deepEqual(model.markers[0].getBufferRange().serialize(), [
        [90, 0],
        [121, 3],
      ]);
    });

    it("counts dense nonliteral regex matches in the renderer worker", async () => {
      await model.search("o.e", { useRegex: true, caseSensitive: true });
      assert.equal(model.getResultCount(), 20000);
      assert.equal(model.pending, false);
      assert.equal(model.error, null);
    });

    it("cancels old queries and rejects an edited revision before rebuilding", async () => {
      const old = model.search("one");
      await model.search("two");
      await old;
      assert.equal(model.getResultCount(), 20000);
      assert.equal(model.getFindOptions().findPattern, "two");
      editor.insertText("two ");
      assert.equal(model.pending, true);
      await model.search("two");
      assert.equal(model.getResultCount(), 20001);
    });

    it("does not let an oversized multiline error survive a new supported query", async (testContext) => {
      const errors = testContext.mock.fn();
      model.onDidError(errors);
      editor.setText("one\n".repeat(2100000));
      await model.search("[\\s\\S]*one", { useRegex: true });
      assert.ok(errors.mock.callCount() > 0);
      assert.equal(model.pending, false);
      await model.search("missing", { useRegex: false });
      assert.equal(model.getResultCount(), 0);
      assert.equal(model.pending, false);
    });

    it("replaces every match outside the marker cap and preserves one undo operation", async () => {
      const buffer = editor.getBuffer();
      const tracked = [];
      const layer = buffer.addMarkerLayer({
        destroyInvalidatedMarkers: true,
        trackRanges(entries) {
          tracked.push(buffer.getTextSnapshot().slice(0, 20));
          return entries.map(({ id }) => ({ id, range: null }));
        },
      });
      layer.markRange(
        [
          [0, 0],
          [0, 3],
        ],
        { invalidate: "never" },
      );
      await model.search("one", { caseSensitive: true });
      await model.replaceAllMatches("found");
      assert.equal(editor.getText(), "found two\n".repeat(20000));
      assert.equal(tracked[0], "found two\none two\non");
      assert.equal(model.getResultCount(), 0);
      assert.equal(model.pending, false);
      editor.undo();
      assert.equal(editor.getText(), "one two\n".repeat(20000));
    });

    it("reports committed listener failures and refreshes results for the changed source", async (testContext) => {
      await model.search("one", { caseSensitive: true });
      const errors = testContext.mock.fn();
      model.onDidError(errors);
      const lease = editor.getBuffer().onDidChangeText(() => {
        throw new Error("replacement listener failed");
      });
      try {
        await model.replaceAllMatches("found");
      } finally {
        lease.dispose();
      }
      assert.equal(editor.getText(), "found two\n".repeat(20000));
      assert.ok(errors.mock.callCount() > 0);
      assert.equal(errors.mock.calls.at(-1).arguments[0].committed, true);
      assert.equal(model.getResultCount(), 0);
      assert.equal(model.pending, false);
      editor.undo();
      assert.equal(editor.getText(), "one two\n".repeat(20000));
    });

    for (const change of ["query", "editor"]) {
      it(`drops a committed listener error when the ${change} changes during result refresh`, async (testContext) => {
        await model.search("one", { caseSensitive: true });
        const errors = testContext.mock.fn();
        model.onDidError(errors);
        const lease = editor.getBuffer().onDidChangeText(() => {
          throw new Error("replacement listener failed");
        });
        let started,
          release,
          held = true;
        const refreshing = new Promise((resolve) => (started = resolve));
        const gate = new Promise((resolve) => (release = resolve));
        const recreate = model.recreateMarkers;
        testContext.mock.method(model, "recreateMarkers", function (...args) {
          const result = recreate.apply(this, args);
          if (!held) return result;
          held = false;
          started();
          return result.then(() => gate);
        });
        let other;
        const replacing = model.replaceAllMatches("found");
        try {
          await refreshing;
          if (change === "query") await model.search("two");
          else {
            other = lumine.workspace.buildTextEditor();
            other.setText("one unrelated");
            model.setEditor(other);
          }
          release();
          await replacing;
          assert.equal(errors.mock.callCount(), 0);
          assert.equal(model.error, null);
          assert.equal(model.getResultCount(), change === "query" ? 20000 : 1);
          assert.equal(model.pending, false);
        } finally {
          release();
          lease.dispose();
          if (other) {
            model.setEditor(editor);
            other.destroy();
          }
        }
      });
    }
  });
});
