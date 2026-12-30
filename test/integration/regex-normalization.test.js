const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Native buffer regex normalization", () => {
  let main, service, editor;

  beforeEach(async (t) => {
    for (const method of ["openExternal", "openPath", "showItemInFolder", "openApplication"])
      t.mock.method(lumine.shell, method, globalThis.mockResult.value(Promise.resolve()));
    const openWindowResult = Promise.resolve();
    t.mock.method(lumine.application, "openWindow", () => openWindowResult);
    t.mock.method(lumine.notifications, "beep", () => {});
    globalThis.attachToDOM(lumine.workspace.getElement());
    await lumine.packages.activatePackage("language-regex");
    main = (await lumine.packages.activatePackage("search-panel")).mainModule;
    editor = await lumine.workspace.open();
    service = main.provideSearchControl();
    service.getFindOptions().set({ useRegex: true });
  });

  afterEach(async () => {
    if (lumine.packages.isPackageActive("search-panel"))
      await lumine.packages.deactivatePackage("search-panel");
    if (lumine.packages.isPackageLoaded("search-panel"))
      await lumine.packages.unloadPackage("search-panel");
    editor?.destroy();
    main = service = editor = null;
  });

  function matchedText() {
    return service
      .resultsMarkerLayerForTextEditor(editor)
      .getMarkers()
      .map((marker) => editor.getTextInBufferRange(marker.getBufferRange()));
  }

  it("keeps newline character classes from matching a question mark", () => {
    editor.setText("one?two\nend");
    service.search("[\\n]");
    assert.deepEqual(matchedText(), ["\n"]);
  });

  it("preserves an escaped literal backslash followed by n", () => {
    editor.setText("literal\\n\nend");
    service.search("\\\\n");
    assert.deepEqual(matchedText(), ["\\n"]);
  });

  it("uses selected Unicode text with a hyphen as a valid escaped regex", async () => {
    editor.setText("żółw-test");
    editor.selectAll();
    await lumine.commands.dispatch(
      editor.getElement(),
      "search-panel:use-selection-as-find-pattern",
    );
    assert.deepEqual(matchedText(), ["żółw-test"]);
    assert.equal(main.findView.refs.descriptionLabel.classList.contains("text-error"), false);
  });

  it("keeps ordinary newline matching", () => {
    editor.setText("one\ntwo\nend");
    service.search("\\n");
    assert.deepEqual(matchedText(), ["\n", "\n"]);
  });

  it("keeps ordinary newline matching across CRLF and LF", () => {
    editor.setText("one\r\ntwo\nend");
    service.search("\\n");
    assert.deepEqual(matchedText(), ["\r\n", "\n"]);
  });

  it("preserves explicitly requested CRLF matching", () => {
    editor.setText("one\r\ntwo\nend");
    service.search("\\r\\n");
    assert.deepEqual(matchedText(), ["\r\n"]);
  });

  it("normalizes each newline according to its own preceding escape", () => {
    const options = service.getFindOptions();
    const regex = options.getFindPatternRegex(false, String.raw`\r\n\r?\n\\r\n[\n]\n`);
    assert.equal(regex.source, String.raw`\r\n\r?\n\\r(?:\r?\n)[\n](?:\r?\n)`);
    assert.equal(options.findPattern, "");
  });

  it("keeps a newline quantifier applying to complete CRLF line endings", () => {
    editor.setText("one\r\n\r\nend");
    service.search("\\n+");
    assert.deepEqual(matchedText(), ["\r\n\r\n"]);
  });
});
