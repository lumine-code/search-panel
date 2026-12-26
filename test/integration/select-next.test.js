const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("search-panel select-next commands", () => {
  let editor, editorElement;

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    editor = await lumine.workspace.open();
    editor.setText("foo bar\nfoo baz\nfoo qux\n");
    editorElement = lumine.views.getView(editor);

    await lumine.packages.activatePackage("search-panel");
  });

  const dispatch = (command) => lumine.commands.dispatch(editorElement, command);
  const selectedTexts = () => editor.getSelections().map((s) => s.getText());

  it("does not expose selection actions outside a non-mini editor", () => {
    const mini = lumine.workspace.buildTextEditor({ mini: true });
    lumine.workspace.getElement().appendChild(mini.getElement());
    try {
      for (const suffix of ["select-next", "select-all", "select-undo", "select-skip"]) {
        const command = `search-panel:${suffix}`;
        assert.equal(lumine.commands.canDispatch(editorElement, command), true);
        assert.equal(lumine.commands.canDispatch(lumine.workspace.getElement(), command), false);
        assert.equal(lumine.commands.canDispatch(mini.getElement(), command), false);
      }
      dispatch("search-panel:select-next");
      const ranges = editor.getSelectedBufferRanges();
      lumine.commands.dispatch(lumine.workspace.getElement(), "search-panel:select-all");
      assert.deepEqual(editor.getSelectedBufferRanges(), ranges);
    } finally {
      mini.destroy();
    }
  });

  it("selects the word under the cursor, then the next occurrence", () => {
    editor.setCursorBufferPosition([0, 1]);
    dispatch("search-panel:select-next");
    assert.deepEqual(selectedTexts(), ["foo"]);

    dispatch("search-panel:select-next");
    assert.equal(editor.getSelections().length, 2);
    assert.deepEqual(selectedTexts(), ["foo", "foo"]);
  });

  it("selects all occurrences", () => {
    editor.setCursorBufferPosition([0, 1]);
    dispatch("search-panel:select-all");
    assert.equal(editor.getSelections().length, 3);
    assert.deepEqual(selectedTexts(), ["foo", "foo", "foo"]);
  });

  it("skips the current occurrence and selects the next", () => {
    editor.setCursorBufferPosition([0, 1]);
    dispatch("search-panel:select-next");
    dispatch("search-panel:select-skip");
    dispatch("search-panel:select-next");

    const ranges = editor.getSelectedBufferRanges();
    assert.equal(ranges.length, 2);
    // The first occurrence was skipped, so no selection remains on line 0.
    assert.equal(
      ranges.some((r) => r.start.row === 0),
      false,
    );
  });

  it("undoes the last added selection", () => {
    editor.setCursorBufferPosition([0, 1]);
    dispatch("search-panel:select-next");
    dispatch("search-panel:select-next");
    assert.equal(editor.getSelections().length, 2);

    dispatch("search-panel:select-undo");
    assert.equal(editor.getSelections().length, 1);
  });

  it("undoes the latest live selection after a manual replacement of three occurrences", () => {
    editor.setCursorBufferPosition([0, 1]);
    dispatch("search-panel:select-all");
    const ranges = [0, 1, 2].map((row) => [
      [row, 4],
      [row, 7],
    ]);
    editor.setSelectedBufferRanges(ranges);
    dispatch("search-panel:select-undo");
    assert.deepEqual(
      editor.getSelectedBufferRanges().map((range) => range.serialize()),
      ranges.slice(0, 2),
    );
    assert.deepEqual(selectedTexts(), ["bar", "baz"]);
  });

  const columns = (...pairs) =>
    pairs.map(([start, end]) => [
      [0, start],
      [0, end],
    ]);

  it("restores a partial selection merged by Select Next in its original creation order", (t) => {
    editor.setText("foo foo foo foo");
    editor.setSelectedBufferRanges(columns([12, 14], [0, 3]));
    const snapshot = t.mock.method(editor, "getSelectedBufferRanges");
    dispatch("search-panel:select-next");
    dispatch("search-panel:select-next");
    assert.equal(snapshot.mock.callCount(), 0);
    dispatch("search-panel:select-next");
    assert.deepEqual(selectedTexts(), ["foo", "foo", "foo", "foo"]);
    dispatch("search-panel:select-undo");
    assert.deepEqual(
      editor.getSelectedBufferRanges().map((range) => range.serialize()),
      columns([12, 14], [0, 3], [4, 7], [8, 11]),
    );
  });

  it("undoes a later addition before restoring the merge with its original directions", () => {
    editor.setText("foo foo foo foo");
    const initial = columns([4, 6], [0, 3]);
    editor.setSelectedBufferRanges(initial);
    editor.getSelections()[1].setBufferRange(initial[1], { reversed: true });
    dispatch("search-panel:select-next");
    dispatch("search-panel:select-next");
    dispatch("search-panel:select-undo");
    dispatch("search-panel:select-undo");
    assert.deepEqual(
      editor.getSelectedBufferRanges().map((range) => range.serialize()),
      initial,
    );
    assert.deepEqual(
      editor.getSelections().map((selection) => selection.isReversed()),
      [false, true],
    );
  });

  it("does not capture merge history for adjacent nonempty occurrences", (t) => {
    editor.setText("foofoofoo");
    editor.setSelectedBufferRanges(columns([0, 3], [3, 6]));
    const read = t.mock.method(editor, "getSelectedBufferRanges");
    dispatch("search-panel:select-next");
    assert.deepEqual(selectedTexts(), ["foo", "foo", "foo"]);
    assert.equal(read.mock.callCount(), 0);
  });

  it("skips a merged match without losing the partial selection it extended", () => {
    editor.setText("foo foo foo");
    editor.setSelectedBufferRanges(columns([4, 6], [0, 3]));
    dispatch("search-panel:select-next");
    dispatch("search-panel:select-skip");
    assert.deepEqual(
      editor.getSelectedBufferRanges().map((range) => range.serialize()),
      columns([4, 6], [0, 3], [8, 11]),
    );
  });

  it("retires the saved merge when a cursor was added independently", () => {
    editor.setText("foo foo foo");
    editor.setSelectedBufferRanges(columns([4, 6], [0, 3]));
    dispatch("search-panel:select-next");
    editor.addCursorAtBufferPosition([0, 10]);
    dispatch("search-panel:select-undo");
    dispatch("search-panel:select-undo");
    assert.deepEqual(
      editor.getSelectedBufferRanges().map((range) => range.serialize()),
      columns([0, 3]),
    );
  });

  for (const change of ["text", "selection"]) {
    it(`ignores the merge after an independent ${change} change`, () => {
      editor.setText("foo foo foo");
      editor.setSelectedBufferRanges(columns([4, 6], [0, 3]));
      dispatch("search-panel:select-next");
      if (change === "text") editor.getBuffer().append("!");
      else editor.setSelectedBufferRanges(columns([1, 3], [8, 11]));
      const current = editor.getSelectedBufferRanges();
      dispatch("search-panel:select-undo");
      assert.deepEqual(editor.getSelectedBufferRanges(), current.slice(0, -1));
    });
  }

  it("rejects an oversized occurrence query before reading the selected text", (t) => {
    editor.setText("x".repeat(65537));
    editor.selectAll();
    const selected = editor.getSelectedBufferRange();
    const read = t.mock.method(editor.getBuffer(), "getTextInRange");
    t.mock.method(lumine.notifications, "addWarning", () => {});
    dispatch("search-panel:select-next");
    dispatch("search-panel:select-all");
    dispatch("search-panel:select-skip");
    assert.equal(read.mock.callCount(), 0);
    assert.deepEqual(editor.getSelectedBufferRange(), selected);
    assert.equal(lumine.notifications.addWarning.mock.callCount(), 3);
  });

  it("reads a selected word once when wrapping, skipping or selecting all", (t) => {
    // Linux also reads the new selection for PRIMARY. Isolate that observer so
    // every read counted here belongs to the search command.
    t.mock.method(editorElement.getComponent(), "didChangeSelectionRange", () => {});
    const options = { singleLine: false, maxLength: 64 * 1024 };
    const read = t.mock.method(editor, "getSelectedText");
    editor.setSelectedBufferRange([
      [2, 0],
      [2, 3],
    ]);
    read.mock.resetCalls();
    dispatch("search-panel:select-next");
    assert.deepEqual(
      read.mock.calls.map((call) => call.arguments),
      [[options]],
    );
    assert.ok(editor.getSelectedBufferRange().start.row === 0);
    read.mock.resetCalls();
    dispatch("search-panel:select-skip");
    assert.deepEqual(
      read.mock.calls.map((call) => call.arguments),
      [[options]],
    );
    assert.equal(editor.getSelectedBufferRange().start.row, 1);
    editor.setCursorBufferPosition([0, 1]);
    editor.clearSelections();
    read.mock.resetCalls();
    dispatch("search-panel:select-all");
    assert.deepEqual(
      read.mock.calls.map((call) => call.arguments),
      [[options]],
    );
    assert.deepEqual(selectedTexts(), ["foo", "foo", "foo"]);
  });

  it("uses the surviving selection for a skip when selected texts differ", () => {
    editor.setSelectedBufferRanges([
      [
        [0, 0],
        [0, 3],
      ],
      [
        [0, 4],
        [0, 7],
      ],
    ]);
    dispatch("search-panel:select-skip");
    assert.deepEqual(selectedTexts(), ["foo", "foo"]);
    assert.equal(editor.getSelectedBufferRange().start.row, 1);
  });

  it("keeps both selections intact when the surviving query exceeds the budget", (t) => {
    editor.setText("x".repeat(65537) + "\nfoo");
    editor.setSelectedBufferRanges([
      [
        [0, 0],
        [0, 65537],
      ],
      [
        [1, 0],
        [1, 3],
      ],
    ]);
    const ranges = editor.getSelectedBufferRanges();
    const read = t.mock.method(editor.getBuffer(), "getTextInRange");
    t.mock.method(lumine.notifications, "addWarning", () => {});
    dispatch("search-panel:select-skip");
    assert.deepEqual(editor.getSelectedBufferRanges(), ranges);
    assert.equal(lumine.notifications.addWarning.mock.callCount(), 1);
    assert.equal(read.mock.callCount(), 0);
  });

  it("rejects empty-selection word lookup before scanning a giant row", (t) => {
    editor.setText("x".repeat(65537));
    editor.setCursorBufferPosition([0, 100]);
    const word = t.mock.method(editor.getLastCursor(), "getCurrentWordBufferRange", () => {
      throw new Error("Unexpected whole-line scan");
    });
    t.mock.method(lumine.notifications, "addWarning", () => {});
    dispatch("search-panel:select-next");
    assert.equal(word.mock.callCount(), 0);
    assert.equal(editor.getSelectedBufferRange().isEmpty(), true);
    assert.ok(lumine.notifications.addWarning.mock.callCount() > 0);
  });

  it("checks all cursor positions before expanding words without copying the cursor list", (t) => {
    editor.setText("x".repeat(65537) + "\nsmall");
    editor.setCursorBufferPosition([0, 100]);
    editor.addCursorAtBufferPosition([1, 1]);
    const cursors = t.mock.method(editor, "getCursors");
    const expand = t.mock.method(editor, "selectWordsContainingCursors", () => {});
    t.mock.method(lumine.notifications, "addWarning", () => {});
    dispatch("search-panel:select-all");
    assert.equal(expand.mock.callCount(), 0);
    assert.equal(cursors.mock.callCount(), 0);
    assert.equal(lumine.notifications.addWarning.mock.callCount(), 1);
  });

  it("reports excessive occurrence selections without silently selecting a prefix", (t) => {
    editor.setText("one ".repeat(2500));
    editor.setSelectedBufferRange([
      [0, 0],
      [0, 3],
    ]);
    t.mock.method(lumine.notifications, "addWarning", () => {});
    dispatch("search-panel:select-all");
    assert.equal(editor.getSelections().length, 1);
    assert.equal(editor.getSelectedText(), "one");
    assert.ok(lumine.notifications.addWarning.mock.callCount() > 0);
  });

  it("preserves whole-word boundaries while scanning the literal occurrence", () => {
    editor.setText("foo foobar\nfoo\tfoo");
    editor.setCursorBufferPosition([0, 1]);
    dispatch("search-panel:select-next");
    const model = lumine.packages
      .getActivePackage("search-panel")
      .mainModule.selectNextObjects.get(editor);
    assert.equal(model.wordSelected, true);
    dispatch("search-panel:select-all");
    assert.deepEqual(
      editor.getSelectedBufferRanges().map((item) => item.serialize()),
      [
        [
          [0, 0],
          [0, 3],
        ],
        [
          [1, 0],
          [1, 3],
        ],
        [
          [1, 4],
          [1, 7],
        ],
      ],
    );
  });
});
