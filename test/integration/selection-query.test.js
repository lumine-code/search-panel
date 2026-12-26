const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const { MAX_SELECTION_QUERY_UNITS, getSelectionText } = require("../../lib/selection-query");

describe("Selection-derived search fields", () => {
  let main, editor;

  beforeEach(async (t) => {
    editor = await lumine.workspace.open();
    main = (await lumine.packages.activatePackage("search-panel")).mainModule;
    main.createFindView();
    main.createProjectFindView();
    t.mock.method(lumine.notifications, "addWarning", () => {});
  });

  it("checks multiline selection metadata before automatic Find, Replace and project prefills", (t) => {
    editor.setText("first\nsecond\n");
    editor.selectAll();
    main.findView.findEditor.setText("find seed");
    main.findView.replaceEditor.setText("replace seed");
    main.projectFindView.findEditor.setText("find seed");
    const read = t.mock.method(editor.getBuffer(), "getTextInRange");

    main.findView.focusFindEditor();
    main.findView.focusReplaceEditor();
    main.projectFindView.focusFindElement();

    assert.equal(read.mock.callCount(), 0);
    assert.equal(main.findView.findEditor.getText(), "find seed");
    assert.equal(main.findView.replaceEditor.getText(), "replace seed");
    assert.equal(main.projectFindView.findEditor.getText(), "find seed");
  });

  it("preflights oversized single-line selections without reading or truncating them", (t) => {
    editor.setText("x".repeat(MAX_SELECTION_QUERY_UNITS + 1));
    editor.selectAll();
    const read = t.mock.method(editor.getBuffer(), "getTextInRange");
    main.findView.findEditor.setText("keep");
    main.findView.focusFindEditor();
    main.findView.focusReplaceEditor();
    main.projectFindView.focusFindElement();
    assert.equal(read.mock.callCount(), 0);
    assert.equal(main.findView.findEditor.getText(), "keep");
    assert.equal(lumine.notifications.addWarning.mock.callCount(), 0);
  });

  it("reports oversized explicit seeds and never navigates with the old query or a word fallback", (t) => {
    editor.setText("x".repeat(MAX_SELECTION_QUERY_UNITS + 1));
    editor.selectAll();
    main.findView.findEditor.setText("keep");
    main.findView.replaceEditor.setText("keep replacement");
    const read = t.mock.method(editor.getBuffer(), "getTextInRange");
    const word = t.mock.method(editor, "getWordUnderCursor", () => {
      throw new Error("Unexpected word fallback");
    });
    const next = t.mock.method(main.findView, "findNext", () => {});
    const previous = t.mock.method(main.findView, "findPrevious", () => {});

    main.findView.findNextSelected();
    main.findView.findPreviousSelected();
    assert.equal(main.findView.setSelectionAsReplacePattern(), false);
    assert.equal(main.projectFindView.setSelectionAsFindPattern(), false);
    assert.equal(main.projectFindView.setSelectionAsReplacePattern(), false);

    assert.equal(read.mock.callCount(), 0);
    assert.equal(word.mock.callCount(), 0);
    assert.equal(next.mock.callCount(), 0);
    assert.equal(previous.mock.callCount(), 0);
    assert.equal(main.findView.findEditor.getText(), "keep");
    assert.equal(main.findView.replaceEditor.getText(), "keep replacement");
    assert.ok(
      ((calls, expected) => calls.some((call) => isDeepStrictEqual(call.arguments, expected)))(
        lumine.notifications.addWarning.mock.calls,
        [
          "Unable to use the search selection",
          {
            detail:
              "The selection is too large for a search field.\n\nUse a shorter selection to fill this field. Searching within the full selection remains available.",
            dismissable: true,
          },
        ],
      ),
    );
    assert.ok(main.findView.refs.descriptionLabel.textContent.includes("too large"));
  });

  it("keeps an arbitrary selection getter failure below its heading without replacing the query", (t) => {
    editor.setText("selected text");
    editor.selectAll();
    main.findView.findEditor.setText("keep");
    const message = String.raw`Cannot read C:\Projects\[demo]\_draft.txt`;
    const getSelectedText = editor.getSelectedText;
    const getSelectedTextFailure = new Error(message);
    const read = t.mock.method(editor, "getSelectedText", () => {
      throw typeof getSelectedTextFailure === "string"
        ? new Error(getSelectedTextFailure)
        : getSelectedTextFailure;
    });
    try {
      assert.equal(main.findView.setSelectionAsFindPattern(), false);
      assert.equal(read.mock.callCount(), 1);
      assert.equal(main.findView.findEditor.getText(), "keep");
      assert.ok(main.findView.refs.descriptionLabel.textContent.includes(message));
      assert.deepEqual(
        lumine.notifications.addWarning.mock.calls.map((call) => call.arguments),
        [["Unable to use the search selection", { detail: message, dismissable: true }]],
      );
    } finally {
      editor.getSelectedText = getSelectedText;
    }
  });

  it("rejects whole-line word fallback before scanning a giant row", (t) => {
    editor.setText("x".repeat(MAX_SELECTION_QUERY_UNITS + 1));
    editor.setCursorBufferPosition([0, 100]);
    const word = t.mock.method(editor, "getWordUnderCursor", () => {
      throw new Error("Unexpected whole-line word scan");
    });
    assert.equal(main.findView.setSelectionAsFindPattern(), false);
    assert.equal(word.mock.callCount(), 0);
    assert.ok(lumine.notifications.addWarning.mock.callCount() > 0);
  });

  it("still searches the entire large selected range", async (t) => {
    editor.setText("one\n".repeat(20000));
    editor.selectAll();
    t.mock.method(editor, "getSelectedText", () => {
      throw new Error("Selection scopes must use ranges");
    });
    await main.findModel.search("one", { inCurrentSelection: true, caseSensitive: true });
    assert.equal(main.findModel.getResultCount(), 20000);
    assert.equal(lumine.notifications.addWarning.mock.callCount(), 0);
  });

  it("retains ordinary multiline explicit selection patterns exactly", () => {
    editor.setText("first\nsecond");
    editor.selectAll();
    assert.equal(main.findView.setSelectionAsFindPattern(), true);
    assert.equal(main.findView.findEditor.getText(), "first\nsecond");
  });

  it("uses adapter metadata before its getter and preserves argument-free string adapters", (t) => {
    const read = t.mock.fn(() => "first\nsecond");
    const adapter = {
      getSelectedText: read,
      getSelectedBufferRange: () => ({
        start: { row: 0, column: 0 },
        end: { row: 0, column: MAX_SELECTION_QUERY_UNITS + 1 },
      }),
    };
    assert.equal(getSelectionText(adapter, { singleLine: true, automatic: true }), "");
    assert.throws(
      () => getSelectionText(adapter),
      (error) => error instanceof Error && /too large/.test(error.message),
    );
    adapter.getSelectedBufferRange = () => ({ start: [0, 0], end: [1, 0] });
    adapter.getBuffer = () => ({
      characterIndexForPosition: ([row]) => row * (MAX_SELECTION_QUERY_UNITS + 1),
    });
    assert.throws(
      () => getSelectionText(adapter),
      (error) => error instanceof Error && /too large/.test(error.message),
    );
    assert.equal(read.mock.callCount(), 0);
    delete adapter.getSelectedBufferRange;
    assert.equal(getSelectionText(adapter, { singleLine: true, automatic: true }), "");
    assert.equal(getSelectionText(adapter), "first\nsecond");
    assert.deepEqual(
      read.mock.calls.map((call) => call.arguments),
      [[], []],
    );
  });

  it("starts a single search for each selection navigation", (t) => {
    editor.setText("one two one");
    editor.setSelectedBufferRange([
      [0, 0],
      [0, 3],
    ]);
    const search = t.mock.method(main.findView.target, "search");
    main.findView.findNextSelected();
    assert.equal(search.mock.callCount(), 1);
    assert.equal(editor.getSelectedBufferRange().start.column, 8);
    main.findView.findPreviousSelected();
    assert.equal(search.mock.callCount(), 2);
    assert.ok(editor.getSelectedBufferRange().start.column === 0);
  });
});
