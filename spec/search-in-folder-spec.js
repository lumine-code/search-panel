const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const folderCommand = "search-panel:project-show-in-current-directory";
const confirmCommand = "search-panel:project-confirm";
const replaceCommand = "search-panel:project-replace-all";
const folderNames = ["has,comma", "{curly}", "!exclamation", "with [brackets]", "with spaces"];

describe("Search in Folder from the tree context menu", () => {
  let temporaryRoot, fixture, originalPaths, roots, main, tree;

  function write(root, ...components) {
    const file = path.join(root, ...components);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "needle\n");
    return file;
  }

  async function searchInFolder(directory) {
    expect(await tree.revealPath(directory, { show: true, focus: false })).toBe("revealed");
    const entry = tree.entryForPath(directory);
    expect(entry?.getPath()).toBe(directory);
    const popup = lumine.contextMenu.showForEvent({ target: entry.directoryName });
    try {
      const item = popup.rootList.items.find(({ template }) => template.command === folderCommand);
      expect(item.template.label).toBe("Search in Folder");
      expect(item.enabled).toBeTrue();
      item.element.click();
      await Promise.resolve();
    } finally {
      if (!popup.closed) popup.close({ cancelled: true });
    }
    return main.projectFindView;
  }

  function search(view) {
    return lumine.commands.dispatch(view.findEditor.element, confirmCommand);
  }

  beforeEach(async () => {
    jasmine.useRealClock();
    originalPaths = lumine.project.getPaths();
    temporaryRoot = fs.realpathSync.native(os.tmpdir());
    fixture = fs.mkdtempSync(path.join(temporaryRoot, "search-in-folder-"));
    roots = ["first", "second"].map((parent) => path.join(fixture, parent, "project"));
    for (const root of roots) {
      write(root, "sibling.txt");
      for (const name of folderNames) write(root, name, "nested", "match.txt");
    }
    lumine.project.setPaths(roots);
    jasmine.attachToDOM(lumine.workspace.getElement());
    await lumine.packages.activatePackage("language-regex");
    main = (await lumine.packages.activatePackage("search-panel")).mainModule;
    tree = (await lumine.packages.activatePackage("tree-view")).mainModule.getTreeViewInstance();
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("search-panel");
    await lumine.packages.deactivatePackage("tree-view");
    lumine.project.setPaths(originalPaths);
    await lumine.fileWatchClient.settlePendingTeardown();
    if (!fixture || path.dirname(fs.realpathSync.native(fixture)) !== temporaryRoot) {
      throw new Error("Unsafe search fixture cleanup");
    }
    await fs.promises.rm(fixture, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it("searches each selected literal folder under exactly its project root", async () => {
    for (const name of folderNames) {
      const directory = path.join(roots[1], name);
      const view = await searchInFolder(directory);
      view.findEditor.setText("needle");
      await search(view);

      expect(view.model.getPaths())
        .withContext(name)
        .toEqual([path.join(directory, "nested", "match.txt")]);
    }
  });

  it("restores manual inclusions, exclusions and history after clearing the folder", async () => {
    const matching = roots.map((root) => write(root, "manual", "nested", "included.js"));
    for (const root of roots) {
      write(root, "manual", "nested", "excluded.js");
      write(root, "manual", "nested", "excluded.txt");
    }
    await lumine.commands.dispatch(lumine.workspace.getElement(), "search-panel:project-show");
    const view = main.projectFindView;
    const glob = "manual/**/*.js,!manual/**/excluded.js";
    view.findEditor.setText("needle");
    view.pathsEditor.setText(glob);
    await search(view);
    expect(view.model.getPaths().sort()).toEqual(matching.sort());

    const draft = "manual/**/included.js";
    view.pathsEditor.setText(draft);
    const directory = path.join(roots[1], "has,comma");
    await searchInFolder(directory);
    await search(view);
    expect(view.model.getPaths()).toEqual([path.join(directory, "nested", "match.txt")]);

    view.refs.clearDirectoryScopeButton.click();
    expect(view.pathsEditor.getText()).toBe(draft);
    expect(main.pathsHistory.items).toEqual([glob]);
    await search(view);
    expect(view.model.getPaths().sort()).toEqual(matching);
    expect(main.pathsHistory.items).toEqual([glob, draft]);
  });

  it("produces no matches if the chosen folder disappears before searching", async () => {
    const directory = path.join(roots[1], "with [brackets]");
    const view = await searchInFolder(directory);
    fs.renameSync(directory, path.join(roots[1], "renamed"));
    view.findEditor.setText("needle");
    await search(view);

    expect(view.model.getPaths()).toEqual([]);
    expect(lumine.commands.canDispatch(view.element, replaceCommand)).toBeFalse();
  });

  it("replaces the prepared matches and refreshes within the selected literal folder", async () => {
    const directory = path.join(roots[1], "!exclamation");
    const selected = path.join(directory, "nested", "match.txt");
    const otherRoot = path.join(roots[0], "!exclamation", "nested", "match.txt");
    const sibling = path.join(roots[1], "sibling.txt");
    const view = await searchInFolder(directory);
    view.findEditor.setText("needle");
    view.replaceEditor.setText("changed");
    await search(view);
    expect(view.model.getPaths()).toEqual([selected]);

    spyOn(lumine.window, "confirm").and.resolveTo(0);
    await lumine.commands.dispatch(view.replaceEditor.element, replaceCommand);

    expect(view.model.getResultsSummary().replacementCount).toBe(1);
    expect(view.model.getPaths()).toEqual([]);
    expect(fs.readFileSync(selected, "utf8")).toBe("changed\n");
    expect(fs.readFileSync(otherRoot, "utf8")).toBe("needle\n");
    expect(fs.readFileSync(sibling, "utf8")).toBe("needle\n");
  });

  it("rejects a pending replacement confirmation when the chosen folder changes", async () => {
    const first = path.join(roots[0], "{curly}");
    const second = path.join(roots[1], "{curly}");
    const view = await searchInFolder(first);
    view.findEditor.setText("needle");
    view.replaceEditor.setText("changed");
    await search(view);
    expect(view.model.getPaths()).toEqual([path.join(first, "nested", "match.txt")]);

    let entered, finish;
    const ready = new Promise((resolve) => (entered = resolve));
    const confirmation = new Promise((resolve) => (finish = resolve));
    spyOn(lumine.window, "confirm").and.callFake(() => {
      entered();
      return confirmation;
    });
    const replacement = lumine.commands.dispatch(view.replaceEditor.element, replaceCommand);
    try {
      const confirming = await Promise.race([
        ready.then(() => true),
        Promise.resolve(replacement).then(() => false),
      ]);
      if (!confirming) throw new Error("Replace All did not request confirmation");
      await searchInFolder(second);
      expect(lumine.commands.canDispatch(view.element, replaceCommand)).toBeFalse();
    } finally {
      finish(0);
      await replacement;
    }

    expect(fs.readFileSync(path.join(first, "nested", "match.txt"), "utf8")).toBe("needle\n");
    expect(fs.readFileSync(path.join(second, "nested", "match.txt"), "utf8")).toBe("needle\n");
  });
});
