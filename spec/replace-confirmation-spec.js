const fs = require("fs");
const path = require("path");
const os = require("os");

describe("Project replacement confirmation ownership", () => {
  let main, view, directory, originalPaths, a, b;
  beforeEach(async () => {
    for (const name of ["openPath", "openExternal", "openApplication", "showItemInFolder"])
      spyOn(lumine.shell, name).and.resolveTo();
    spyOn(lumine.application, "openWindow").and.resolveTo();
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
    jasmine.attachToDOM(lumine.views.getView(lumine.workspace));
    view.findEditor.setText("Alpha");
    view.pathsEditor.setText("a.txt");
    view.replaceEditor.setText("Changed");
    view.model.getFindOptions().set({ useRegex: false });
    await view.search({});
    expect(view.model.getPaths()).toEqual([a]);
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
  it("does not apply an older confirmation to a newer search's actual file", async () => {
    let release, entered;
    const arrival = new Promise((resolve) => (entered = resolve));
    const confirmation = new Promise((resolve) => (release = resolve));
    spyOn(lumine.window, "confirm").and.callFake(() => {
      entered();
      return confirmation;
    });
    const replacing = view.replaceAll();
    try {
      await arrival;
      view.findEditor.setText("Beta");
      view.pathsEditor.setText("b.txt");
      await view.search({});
      expect(view.model.getPaths()).toEqual([b]);
    } finally {
      release(0);
      await replacing;
    }
    expect(fs.readFileSync(a, "utf8")).toBe("Alpha\n");
    expect(fs.readFileSync(b, "utf8")).toBe("Beta\n");
  });

  it("disables replacement when its cached results no longer match the query", () => {
    expect(lumine.commands.canDispatch(view.element, "search-panel:project-replace-all")).toBe(
      true,
    );
    view.findEditor.setText("a different query");
    expect(lumine.commands.canDispatch(view.element, "search-panel:project-replace-all")).toBe(
      false,
    );
  });
  it("still completes a current confirmed replacement through Core filesystem IO", async () => {
    spyOn(lumine.window, "confirm").and.returnValue(Promise.resolve(0));
    await view.replaceAll();
    expect(fs.readFileSync(a, "utf8")).toBe("Changed\n");
    expect(fs.readFileSync(b, "utf8")).toBe("Beta\n");
  });

  it("replaces only the whole words previewed across Unicode text and CRLF lines", async () => {
    fs.writeFileSync(a, "word żword wordż\r\n🦉 e\u0301word word\u0301 word\r\n");
    view.findEditor.setText("word");
    await view.search({ wholeWord: true });
    expect(view.model.getMatchCount()).toBe(2);

    const confirm = spyOn(lumine.window, "confirm").and.resolveTo(0);
    await view.replaceAll();

    expect(confirm.calls.mostRecent()?.args[0]?.detail).toContain("2 times in 1 file");
    expect(view.model.getResultsSummary().replacementCount).toBe(2);
    expect(fs.readFileSync(a, "utf8")).toBe(
      "Changed żword wordż\r\n🦉 e\u0301word word\u0301 Changed\r\n",
    );
  });

  it("expands named, numbered and optional groups from the previewed Unicode matches", async () => {
    fs.writeFileSync(a, "żółć=42\r\ne\u0301lan!\r\n");
    view.findEditor.setText("(?<słowo>\\w+)(?:=([0-9]+))?");
    view.replaceEditor.setText("[$<słowo>:$2:$&:$$]");
    await view.search({ useRegex: true });
    expect(view.model.getMatchCount()).toBe(2);
    await lumine.views.getNextUpdatePromise();
    const pane = lumine.workspace.paneForURI("lumine://search-panel/project-results");
    const results = pane.itemForURI("lumine://search-panel/project-results");
    const { items, itemComponent: RowView } = results.refs.resultsView.refs.listView;
    const previews = [];
    for (const item of items) {
      const row = new RowView({ item });
      const replacement = row.element.querySelector(".replacement");
      if (replacement) previews.push(replacement.textContent);
      await row.destroy();
    }
    expect(previews).toEqual(["[żółć:42:żółć=42:$]", "[e\u0301lan::e\u0301lan:$]"]);

    spyOn(lumine.window, "confirm").and.resolveTo(0);
    await view.replaceAll();

    expect(view.model.getResultsSummary().replacementCount).toBe(2);
    expect(fs.readFileSync(a, "utf8")).toBe(
      "[żółć:42:żółć=42:$]\r\n[e\u0301lan::e\u0301lan:$]!\r\n",
    );
  });

  it("replaces a previewed multiline CRLF match once with its captured groups", async () => {
    fs.writeFileSync(a, "🦉 first\r\nsecond\r\nlast\r\n");
    view.findEditor.setText("(first)\\n(second)");
    view.replaceEditor.setText("$2/$1");
    await view.search({ useRegex: true });
    expect(view.model.getMatchCount()).toBe(1);

    spyOn(lumine.window, "confirm").and.resolveTo(0);
    await view.replaceAll();

    expect(view.model.getResultsSummary().replacementCount).toBe(1);
    expect(fs.readFileSync(a, "utf8")).toBe("🦉 second/first\r\nlast\r\n");
  });

  it("expands a PCRE2 lookbehind capture and both sides of the match", async () => {
    fs.writeFileSync(a, "🦉 foobar!");
    lumine.config.set("search-panel.enablePCRE2", true);
    view.findEditor.setText("(?<=(?<left>foo))bar");
    view.replaceEditor.setText("[$<left>|$`|$']");
    await view.search({ useRegex: true });
    expect(view.model.getMatchCount()).toBe(1);

    spyOn(lumine.window, "confirm").and.resolveTo(0);
    await view.replaceAll();

    expect(view.model.getResultsSummary().replacementCount).toBe(1);
    expect(fs.readFileSync(a, "utf8")).toBe("🦉 foo[foo|🦉 foo|!]!");
  });

  it("applies a zero-width match in an open UTF-8 BOM file and preserves unsaved text", async () => {
    fs.writeFileSync(a, "\ufeff🦉 first word\r\n");
    const editor = await lumine.workspace.open(a);
    try {
      await editor.buffer.getFileWatchStartPromise();
      editor.buffer.insert([0, 0], "word only in buffer\r\n");
      lumine.config.set("search-panel.enablePCRE2", true);
      view.findEditor.setText("(?=(word))");
      view.replaceEditor.setText("<$1>");
      await view.search({ useRegex: true });
      expect(view.model.getMatchCount()).toBe(1);

      spyOn(lumine.window, "confirm").and.resolveTo(0);
      await view.replaceAll();

      expect(view.model.getResultsSummary().replacementErrors).toBeNull();
      expect(view.model.getResultsSummary().replacementCount).toBe(1);
      expect(fs.readFileSync(a, "utf8")).toBe("\ufeff🦉 first <word>word\r\n");
      expect(editor.getText()).toBe("word only in buffer\r\n\ufeff🦉 first <word>word\r\n");
      expect(editor.getFileState()).toBe("modified");
    } finally {
      await lumine.workspace.paneForItem(editor).destroyItem(editor, true);
    }
  });

  it("reports a file changed after preview and still replaces an unchanged file", async () => {
    fs.writeFileSync(a, "Alpha\nOld text\n");
    fs.writeFileSync(b, "Alpha\n");
    lumine.config.set("search-panel.searchContextLineCountAfter", 0);
    view.pathsEditor.setText("");
    await view.search({});
    expect(view.model.getMatchCount()).toBe(2);

    const edited = "Alpha\nNew text\n";
    await holdConfirmation(() => fs.writeFileSync(a, edited));

    const summary = view.model.getResultsSummary();
    expect(summary.replacementCount).toBe(1);
    expect(summary.replacementErrors?.map(({ path }) => path)).toEqual([a]);
    expect(fs.readFileSync(a, "utf8")).toBe(edited);
    expect(fs.readFileSync(b, "utf8")).toBe("Changed\n");
  });

  async function holdConfirmation(change) {
    let release, entered;
    const arrival = new Promise((resolve) => (entered = resolve));
    const confirmation = new Promise((resolve) => (release = resolve));
    spyOn(lumine.window, "confirm").and.callFake(() => {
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
  it("does not reinterpret an accepted replacement when regex mode changes", async () => {
    view.replaceEditor.setText("\\n");
    await holdConfirmation(() => view.model.getFindOptions().set({ useRegex: true }));
    expect(fs.readFileSync(a, "utf8")).toBe("Alpha\n");
  });
  it("does not replace files from a project removed before confirmation", async () => {
    await holdConfirmation(() => lumine.project.setPaths([]));
    expect(fs.readFileSync(a, "utf8")).toBe("Alpha\n");
  });
  it("does not submit a replacement after the actual Package retires", async () => {
    await holdConfirmation(() => lumine.packages.deactivatePackage("search-panel"));
    expect(fs.readFileSync(a, "utf8")).toBe("Alpha\n");
  });

  it("does not apply an approval to a reopened tab sharing the same result model", async () => {
    const original = await view.showResultPane();
    const replace = spyOn(view.model, "replace").and.callThrough();
    await holdConfirmation(async () => {
      await lumine.workspace.paneForItem(original).destroyItem(original, true);
      const current = await view.showResultPane();
      expect(current).not.toBe(original);
      expect(current.model).toBe(original.model);
    });
    expect(replace).not.toHaveBeenCalled();
    expect(fs.readFileSync(a, "utf8")).toBe("Alpha\n");
  });
  it("does not show confirmation after its accepted results-pane open completes late", async () => {
    let release, entered;
    const arrival = new Promise((resolve) => (entered = resolve));
    const held = new Promise((resolve) => (release = resolve));
    const open = view.showResultPane.bind(view);
    spyOn(view, "showResultPane").and.callFake(async () => {
      const pane = await open();
      entered();
      await held;
      return pane;
    });
    const confirm = spyOn(lumine.window, "confirm").and.resolveTo(0);
    const replacing = view.replaceAll();
    try {
      await arrival;
      await lumine.packages.deactivatePackage("search-panel");
    } finally {
      release();
      await replacing;
    }
    expect(confirm).not.toHaveBeenCalled();
    expect(fs.readFileSync(a, "utf8")).toBe("Alpha\n");
  });
});
