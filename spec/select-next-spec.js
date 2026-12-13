describe("search-panel select-next commands", () => {
  let editor, editorElement;

  beforeEach(async () => {
    jasmine.attachToDOM(lumine.workspace.getElement());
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
        expect(lumine.commands.canDispatch(editorElement, command)).toBe(true);
        expect(lumine.commands.canDispatch(lumine.workspace.getElement(), command)).toBe(false);
        expect(lumine.commands.canDispatch(mini.getElement(), command)).toBe(false);
      }
      dispatch("search-panel:select-next");
      const ranges = editor.getSelectedBufferRanges();
      lumine.commands.dispatch(lumine.workspace.getElement(), "search-panel:select-all");
      expect(editor.getSelectedBufferRanges()).toEqual(ranges);
    } finally {
      mini.destroy();
    }
  });

  it("selects the word under the cursor, then the next occurrence", () => {
    editor.setCursorBufferPosition([0, 1]);
    dispatch("search-panel:select-next");
    expect(selectedTexts()).toEqual(["foo"]);

    dispatch("search-panel:select-next");
    expect(editor.getSelections().length).toBe(2);
    expect(selectedTexts()).toEqual(["foo", "foo"]);
  });

  it("selects all occurrences", () => {
    editor.setCursorBufferPosition([0, 1]);
    dispatch("search-panel:select-all");
    expect(editor.getSelections().length).toBe(3);
    expect(selectedTexts()).toEqual(["foo", "foo", "foo"]);
  });

  it("skips the current occurrence and selects the next", () => {
    editor.setCursorBufferPosition([0, 1]);
    dispatch("search-panel:select-next");
    dispatch("search-panel:select-skip");
    dispatch("search-panel:select-next");

    const ranges = editor.getSelectedBufferRanges();
    expect(ranges.length).toBe(2);
    // The first occurrence was skipped, so no selection remains on line 0.
    expect(ranges.some((r) => r.start.row === 0)).toBe(false);
  });

  it("undoes the last added selection", () => {
    editor.setCursorBufferPosition([0, 1]);
    dispatch("search-panel:select-next");
    dispatch("search-panel:select-next");
    expect(editor.getSelections().length).toBe(2);

    dispatch("search-panel:select-undo");
    expect(editor.getSelections().length).toBe(1);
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
    expect(editor.getSelectedBufferRanges()).toEqual(ranges.slice(0, 2));
    expect(selectedTexts()).toEqual(["bar", "baz"]);
  });

  const columns = (...pairs) =>
    pairs.map(([start, end]) => [
      [0, start],
      [0, end],
    ]);

  it("restores a partial selection merged by Select Next in its original creation order", () => {
    editor.setText("foo foo foo foo");
    editor.setSelectedBufferRanges(columns([12, 14], [0, 3]));
    const snapshot = spyOn(editor, "getSelectedBufferRanges").and.callThrough();
    dispatch("search-panel:select-next");
    dispatch("search-panel:select-next");
    expect(snapshot).not.toHaveBeenCalled();
    dispatch("search-panel:select-next");
    expect(selectedTexts()).toEqual(["foo", "foo", "foo", "foo"]);
    dispatch("search-panel:select-undo");
    expect(editor.getSelectedBufferRanges()).toEqual(columns([12, 14], [0, 3], [4, 7], [8, 11]));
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
    expect(editor.getSelectedBufferRanges()).toEqual(initial);
    expect(editor.getSelections().map((selection) => selection.isReversed())).toEqual([
      false,
      true,
    ]);
  });

  it("does not capture merge history for adjacent nonempty occurrences", () => {
    editor.setText("foofoofoo");
    editor.setSelectedBufferRanges(columns([0, 3], [3, 6]));
    const read = spyOn(editor, "getSelectedBufferRanges").and.callThrough();
    dispatch("search-panel:select-next");
    expect(selectedTexts()).toEqual(["foo", "foo", "foo"]);
    expect(read).not.toHaveBeenCalled();
  });

  it("skips a merged match without losing the partial selection it extended", () => {
    editor.setText("foo foo foo");
    editor.setSelectedBufferRanges(columns([4, 6], [0, 3]));
    dispatch("search-panel:select-next");
    dispatch("search-panel:select-skip");
    expect(editor.getSelectedBufferRanges()).toEqual(columns([4, 6], [0, 3], [8, 11]));
  });

  it("retires the saved merge when a cursor was added independently", () => {
    editor.setText("foo foo foo");
    editor.setSelectedBufferRanges(columns([4, 6], [0, 3]));
    dispatch("search-panel:select-next");
    editor.addCursorAtBufferPosition([0, 10]);
    dispatch("search-panel:select-undo");
    dispatch("search-panel:select-undo");
    expect(editor.getSelectedBufferRanges()).toEqual(columns([0, 3]));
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
      expect(editor.getSelectedBufferRanges()).toEqual(current.slice(0, -1));
    });
  }

  it("rejects an oversized occurrence query before reading the selected text", () => {
    editor.setText("x".repeat(65537));
    editor.selectAll();
    const selected = editor.getSelectedBufferRange();
    const read = spyOn(editor.getBuffer(), "getTextInRange").and.callThrough();
    spyOn(lumine.notifications, "addWarning");
    dispatch("search-panel:select-next");
    dispatch("search-panel:select-all");
    dispatch("search-panel:select-skip");
    expect(read).not.toHaveBeenCalled();
    expect(editor.getSelectedBufferRange()).toEqual(selected);
    expect(lumine.notifications.addWarning).toHaveBeenCalledTimes(3);
  });

  it("reads a selected word once when wrapping, skipping or selecting all", () => {
    // Linux also reads the new selection for PRIMARY. Isolate that observer so
    // every read counted here belongs to the search command.
    spyOn(editorElement.getComponent(), "didChangeSelectionRange").and.stub();
    const options = { singleLine: false, maxLength: 64 * 1024 };
    const read = spyOn(editor, "getSelectedText").and.callThrough();
    editor.setSelectedBufferRange([
      [2, 0],
      [2, 3],
    ]);
    read.calls.reset();
    dispatch("search-panel:select-next");
    expect(read).toHaveBeenCalledOnceWith(options);
    expect(editor.getSelectedBufferRange().start.row).toBe(0);
    read.calls.reset();
    dispatch("search-panel:select-skip");
    expect(read).toHaveBeenCalledOnceWith(options);
    expect(editor.getSelectedBufferRange().start.row).toBe(1);
    editor.setCursorBufferPosition([0, 1]);
    editor.clearSelections();
    read.calls.reset();
    dispatch("search-panel:select-all");
    expect(read).toHaveBeenCalledOnceWith(options);
    expect(selectedTexts()).toEqual(["foo", "foo", "foo"]);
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
    expect(selectedTexts()).toEqual(["foo", "foo"]);
    expect(editor.getSelectedBufferRange().start.row).toBe(1);
  });

  it("keeps both selections intact when the surviving query exceeds the budget", () => {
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
    const read = spyOn(editor.getBuffer(), "getTextInRange").and.callThrough();
    spyOn(lumine.notifications, "addWarning");
    dispatch("search-panel:select-skip");
    expect(editor.getSelectedBufferRanges()).toEqual(ranges);
    expect(lumine.notifications.addWarning).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalled();
  });

  it("rejects empty-selection word lookup before scanning a giant row", () => {
    editor.setText("x".repeat(65537));
    editor.setCursorBufferPosition([0, 100]);
    const word = spyOn(editor.getLastCursor(), "getCurrentWordBufferRange").and.throwError(
      "Unexpected whole-line scan",
    );
    spyOn(lumine.notifications, "addWarning");
    dispatch("search-panel:select-next");
    expect(word).not.toHaveBeenCalled();
    expect(editor.getSelectedBufferRange().isEmpty()).toBe(true);
    expect(lumine.notifications.addWarning).toHaveBeenCalled();
  });

  it("checks all cursor positions before expanding words without copying the cursor list", () => {
    editor.setText("x".repeat(65537) + "\nsmall");
    editor.setCursorBufferPosition([0, 100]);
    editor.addCursorAtBufferPosition([1, 1]);
    const cursors = spyOn(editor, "getCursors").and.callThrough();
    const expand = spyOn(editor, "selectWordsContainingCursors");
    spyOn(lumine.notifications, "addWarning");
    dispatch("search-panel:select-all");
    expect(expand).not.toHaveBeenCalled();
    expect(cursors).not.toHaveBeenCalled();
    expect(lumine.notifications.addWarning).toHaveBeenCalledTimes(1);
  });

  it("reports excessive occurrence selections without silently selecting a prefix", () => {
    editor.setText("one ".repeat(2500));
    editor.setSelectedBufferRange([
      [0, 0],
      [0, 3],
    ]);
    spyOn(lumine.notifications, "addWarning");
    dispatch("search-panel:select-all");
    expect(editor.getSelections().length).toBe(1);
    expect(editor.getSelectedText()).toBe("one");
    expect(lumine.notifications.addWarning).toHaveBeenCalled();
  });

  it("preserves whole-word boundaries while scanning the literal occurrence", () => {
    editor.setText("foo foobar\nfoo\tfoo");
    editor.setCursorBufferPosition([0, 1]);
    dispatch("search-panel:select-next");
    const model = lumine.packages
      .getActivePackage("search-panel")
      .mainModule.selectNextObjects.get(editor);
    expect(model.wordSelected).toBe(true);
    dispatch("search-panel:select-all");
    expect(editor.getSelectedBufferRanges()).toEqual([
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
    ]);
  });
});
