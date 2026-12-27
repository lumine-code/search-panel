const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const os = require("os");

describe("Project replacement confirmation ownership", () => {
  let main, view, directory, originalPaths, a, b;
  beforeEach(async (t) => {
    for (const name of ["openPath", "openExternal", "openApplication", "showItemInFolder"])
      t.mock.method(lumine.shell, name, async () => {});
    t.mock.method(lumine.application, "openWindow", async () => {});
    await lumine.packages.activatePackage("language-regex");
    originalPaths = lumine.project.getPaths();
    directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "project-replace-confirm-")));
    a = path.join(directory, "a.txt");
    b = path.join(directory, "b.txt");
    fs.writeFileSync(a, "Alpha\n");
    fs.writeFileSync(b, "Beta\n");
    lumine.project.setPaths([directory]);
    const pack = await lumine.packages.activatePackage("search-panel");
    main = pack.mainModule;
    main.createProjectFindView();
    view = main.projectFindView;
    const workspace = lumine.views.getView(lumine.workspace);
    if (!workspace.isConnected) {
      document.body.appendChild(workspace);
      t.after(() => workspace.remove());
    }
    view.findEditor.setText("Alpha");
    view.pathsEditor.setText("a.txt");
    view.replaceEditor.setText("Changed");
    view.model.getFindOptions().set({ useRegex: false });
    await view.search({});
    assert.deepEqual(view.model.getPaths(), [a]);
  });
  afterEach(async () => {
    await lumine.packages.deactivatePackage("search-panel");
    lumine.project.setPaths(originalPaths);
    await lumine.fileWatchClient.settlePendingTeardown();
    const relative = path.relative(fs.realpathSync(os.tmpdir()), fs.realpathSync(directory));
    if (
      !relative ||
      path.isAbsolute(relative) ||
      relative === ".." ||
      relative.startsWith(`..${path.sep}`)
    )
      throw new Error("Fixture directory escaped its owned temporary root");
    fs.rmSync(directory, { recursive: true, force: true });
  });
  it("does not apply an older confirmation to a newer search's actual file", async (t) => {
    let release, entered;
    const arrival = new Promise((resolve) => (entered = resolve));
    const confirmation = new Promise((resolve) => (release = resolve));
    t.mock.method(lumine.window, "confirm", () => {
      entered();
      return confirmation;
    });
    const replacing = view.replaceAll();
    try {
      await arrival;
      view.findEditor.setText("Beta");
      view.pathsEditor.setText("b.txt");
      await view.search({});
      assert.deepEqual(view.model.getPaths(), [b]);
    } finally {
      release(0);
      await replacing;
    }
    assert.equal(fs.readFileSync(a, "utf8"), "Alpha\n");
    assert.equal(fs.readFileSync(b, "utf8"), "Beta\n");
  });

  it("disables replacement when its cached results no longer match the query", () => {
    assert.equal(
      lumine.commands.canDispatch(view.element, "search-panel:project-replace-all"),
      true,
    );
    view.findEditor.setText("a different query");
    assert.equal(
      lumine.commands.canDispatch(view.element, "search-panel:project-replace-all"),
      false,
    );
  });
  it("still completes a current confirmed replacement through Core filesystem IO", async (t) => {
    const confirmResult = Promise.resolve(0);
    t.mock.method(lumine.window, "confirm", () => confirmResult);
    await view.replaceAll();
    assert.equal(fs.readFileSync(a, "utf8"), "Changed\n");
    assert.equal(fs.readFileSync(b, "utf8"), "Beta\n");
  });

  it("replaces only the whole words previewed across Unicode text and CRLF lines", async (t) => {
    fs.writeFileSync(a, "word żword wordż\r\n🦉 e\u0301word word\u0301 word\r\n");
    view.findEditor.setText("word");
    await view.search({ wholeWord: true });
    assert.equal(view.model.getMatchCount(), 2);

    const confirm = t.mock.method(lumine.window, "confirm", async () => 0);
    await view.replaceAll();

    assert.ok(confirm.mock.calls.at(-1)?.arguments[0]?.detail?.includes("2 times in 1 file"));
    assert.equal(view.model.getResultsSummary().replacementCount, 2);
    assert.equal(
      fs.readFileSync(a, "utf8"),
      "Changed żword wordż\r\n🦉 e\u0301word word\u0301 Changed\r\n",
    );
  });

  it("expands named, numbered and optional groups from the previewed Unicode matches", async (t) => {
    fs.writeFileSync(a, "żółć=42\r\ne\u0301lan!\r\n");
    view.findEditor.setText("(?<słowo>\\w+)(?:=([0-9]+))?");
    view.replaceEditor.setText("[$<słowo>:$2:$&:$$]");
    await view.search({ useRegex: true });
    assert.equal(view.model.getMatchCount(), 2);
    await lumine.views.getNextUpdatePromise();
    const pane = lumine.workspace.paneForURI("lumine://search-panel/project-results");
    const results = pane.itemForURI("lumine://search-panel/project-results");
    const list = results.refs.resultsView.refs.listView.element;
    await waitForFrames(() => list.querySelectorAll(".replacement").length === 2);
    const previews = Array.from(list.querySelectorAll(".replacement"), (node) => node.textContent);
    assert.deepEqual(previews, ["[żółć:42:żółć=42:$]", "[e\u0301lan::e\u0301lan:$]"]);

    t.mock.method(lumine.window, "confirm", async () => 0);
    await view.replaceAll();

    assert.equal(view.model.getResultsSummary().replacementCount, 2);
    assert.equal(
      fs.readFileSync(a, "utf8"),
      "[żółć:42:żółć=42:$]\r\n[e\u0301lan::e\u0301lan:$]!\r\n",
    );
  });

  it("replaces a previewed multiline CRLF match once with its captured groups", async (t) => {
    fs.writeFileSync(a, "🦉 first\r\nsecond\r\nlast\r\n");
    view.findEditor.setText("(first)\\n(second)");
    view.replaceEditor.setText("$2/$1");
    await view.search({ useRegex: true });
    assert.equal(view.model.getMatchCount(), 1);

    t.mock.method(lumine.window, "confirm", async () => 0);
    await view.replaceAll();

    assert.equal(view.model.getResultsSummary().replacementCount, 1);
    assert.equal(fs.readFileSync(a, "utf8"), "🦉 second/first\r\nlast\r\n");
  });

  it("expands a PCRE2 lookbehind capture and both sides of the match", async (t) => {
    fs.writeFileSync(a, "🦉 foobar!");
    lumine.config.set("search-panel.enablePCRE2", true);
    view.findEditor.setText("(?<=(?<left>foo))bar");
    view.replaceEditor.setText("[$<left>|$`|$']");
    await view.search({ useRegex: true });
    assert.equal(view.model.getMatchCount(), 1);

    t.mock.method(lumine.window, "confirm", async () => 0);
    await view.replaceAll();

    assert.equal(view.model.getResultsSummary().replacementCount, 1);
    assert.equal(fs.readFileSync(a, "utf8"), "🦉 foo[foo|🦉 foo|!]!");
  });

  it("applies a zero-width match in an open UTF-8 BOM file and preserves unsaved text", async (t) => {
    fs.writeFileSync(a, "\ufeff🦉 first word\r\n");
    const editor = await lumine.workspace.open(a);
    try {
      await editor.buffer.getFileWatchStartPromise();
      editor.buffer.insert([0, 0], "word only in buffer\r\n");
      lumine.config.set("search-panel.enablePCRE2", true);
      view.findEditor.setText("(?=(word))");
      view.replaceEditor.setText("<$1>");
      await view.search({ useRegex: true });
      assert.equal(view.model.getMatchCount(), 1);

      t.mock.method(lumine.window, "confirm", async () => 0);
      await view.replaceAll();

      assert.equal(view.model.getResultsSummary().replacementErrors, null);
      assert.equal(view.model.getResultsSummary().replacementCount, 1);
      assert.equal(fs.readFileSync(a, "utf8"), "\ufeff🦉 first <word>word\r\n");
      assert.equal(editor.getText(), "word only in buffer\r\n\ufeff🦉 first <word>word\r\n");
      assert.equal(editor.getFileState(), "modified");
    } finally {
      await lumine.workspace.paneForItem(editor).destroyItem(editor, true);
    }
  });

  it("reports a file changed after preview and still replaces an unchanged file", async (t) => {
    const notify = t.mock.method(lumine.notifications, "addError", () => {});
    fs.writeFileSync(a, "Alpha\nOld text\n");
    fs.writeFileSync(b, "Alpha\n");
    lumine.config.set("search-panel.searchContextLineCountAfter", 0);
    view.pathsEditor.setText("");
    await view.search({});
    assert.equal(view.model.getMatchCount(), 2);

    const edited = "Alpha\nNew text\n";
    await holdConfirmation(t, () => fs.writeFileSync(a, edited));

    const summary = view.model.getResultsSummary();
    assert.equal(summary.replacementCount, 1);
    assert.deepEqual(
      summary.replacementErrors?.map(({ path }) => path),
      [a],
    );
    assert.equal(fs.readFileSync(a, "utf8"), edited);
    assert.equal(fs.readFileSync(b, "utf8"), "Changed\n");
    assert.equal(notify.mock.callCount(), 1);
    assert.ok(notify.mock.calls[0].arguments[1].detail.includes(a));
    const pane = await view.showResultPane();
    assert.equal(pane.element.querySelector(".error-list"), null);
  });

  it("reports a failed worker and refreshes the preview from disk", async (t) => {
    const notify = t.mock.method(lumine.notifications, "addError", () => {});
    t.mock.method(lumine.window, "confirm", async () => 0);
    t.mock.method(lumine.workspace, "replaceSearchResults", async () => {
      fs.writeFileSync(a, "Changed\n");
      throw new Error("worker stopped");
    });
    await view.replaceAll();
    assert.equal(notify.mock.callCount(), 1);
    assert.equal(notify.mock.calls[0].arguments[1].detail, "worker stopped");
    assert.equal(view.model.getMatchCount(), 0);
    assert.equal(view.refs.replacmentInfoBlock.style.display, "none");
    assert.equal(view.canReplaceResults, false);
  });

  it("clears obsolete results and reports a failed scan after a successful write", async (t) => {
    const notify = t.mock.method(lumine.notifications, "addError", () => {});
    t.mock.method(lumine.window, "confirm", async () => 0);
    t.mock.method(lumine.workspace, "scan", async () => {
      throw new Error("refresh failed");
    });
    await view.replaceAll();
    assert.equal(fs.readFileSync(a, "utf8"), "Changed\n");
    assert.equal(notify.mock.callCount(), 1);
    assert.equal(notify.mock.calls[0].arguments[1].detail, "refresh failed");
    assert.equal(view.model.getMatchCount(), 0);
    assert.equal(view.refs.descriptionLabel.textContent, "Find in Project");
    assert.equal(view.canReplaceResults, false);
  });

  async function holdConfirmation(t, change) {
    let release, entered;
    const arrival = new Promise((resolve) => (entered = resolve));
    const confirmation = new Promise((resolve) => (release = resolve));
    t.mock.method(lumine.window, "confirm", () => {
      entered();
      return confirmation;
    });
    const replacing = view.replaceAll();
    try {
      await arrival;
      await change();
    } finally {
      release(0);
      await replacing;
    }
  }
  it("does not reinterpret an accepted replacement when regex mode changes", async (t) => {
    view.replaceEditor.setText("\\n");
    await holdConfirmation(t, () => view.model.getFindOptions().set({ useRegex: true }));
    assert.equal(fs.readFileSync(a, "utf8"), "Alpha\n");
  });
  it("does not replace files from a project removed before confirmation", async (t) => {
    await holdConfirmation(t, () => lumine.project.setPaths([]));
    assert.equal(fs.readFileSync(a, "utf8"), "Alpha\n");
  });
  it("does not submit a replacement after the actual Package retires", async (t) => {
    await holdConfirmation(t, () => lumine.packages.deactivatePackage("search-panel"));
    assert.equal(fs.readFileSync(a, "utf8"), "Alpha\n");
  });

  it("does not apply an approval to a reopened tab sharing the same result model", async (t) => {
    const original = await view.showResultPane();
    const replace = t.mock.method(view.model, "replace");
    await holdConfirmation(t, async () => {
      await lumine.workspace.paneForItem(original).destroyItem(original, true);
      const current = await view.showResultPane();
      assert.notEqual(current, original);
      assert.equal(current.model, original.model);
    });
    assert.equal(replace.mock.callCount(), 0);
    assert.equal(fs.readFileSync(a, "utf8"), "Alpha\n");
  });
  it("does not show confirmation after its accepted results-pane open completes late", async (t) => {
    let release, entered;
    const arrival = new Promise((resolve) => (entered = resolve));
    const held = new Promise((resolve) => (release = resolve));
    const open = view.showResultPane.bind(view);
    t.mock.method(view, "showResultPane", async () => {
      const pane = await open();
      entered();
      await held;
      return pane;
    });
    const confirm = t.mock.method(lumine.window, "confirm", async () => 0);
    const replacing = view.replaceAll();
    try {
      await arrival;
      await lumine.packages.deactivatePackage("search-panel");
    } finally {
      release();
      await replacing;
    }
    assert.equal(confirm.mock.callCount(), 0);
    assert.equal(fs.readFileSync(a, "utf8"), "Alpha\n");
  });
});
