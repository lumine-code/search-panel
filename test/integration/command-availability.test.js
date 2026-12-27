const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

describe("Search command availability", () => {
  let main;
  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage("search-panel")).mainModule;
  });
  afterEach(() => lumine.packages.deactivatePackage("search-panel"));

  it("checks the current surface without constructing the search runtime", async (t) => {
    const ensure = t.mock.method(main, "ensureRuntime");
    const target = lumine.workspace.getElement();
    assert.equal(lumine.commands.canDispatch(target, "search-panel:find-next"), false);
    const editor = await lumine.workspace.open();
    assert.equal(lumine.commands.canDispatch(target, "search-panel:find-next-selected"), true);
    assert.equal(main.isSearchAvailable({ target }, true), true);
    editor.setReadOnly(true);
    assert.equal(lumine.commands.canDispatch(target, "search-panel:find-next-selected"), true);
    assert.equal(main.isSearchAvailable({ target }, true), false);
    assert.equal(ensure.mock.callCount(), 0);
  });

  it("uses passive adapter capabilities before the adapter has ever been constructed", (t) => {
    const element = document.createElement("div");
    const item = { getTitle: () => "Adapter target", getElement: () => element };
    const pane = lumine.workspace.getCenter().getActivePane();
    pane.addItem(item);
    pane.activateItem(item);
    const create = t.mock.fn(() => {
      throw new Error("Queries must not create adapters");
    });
    const service = main.consumeSearchAdapter({
      handlesItem: (candidate) => candidate === item,
      canReplaceItem: () => false,
      getAdapterForItem: create,
    });
    assert.equal(lumine.commands.canDispatch(element, "search-panel:find-next-selected"), true);
    assert.equal(main.isSearchAvailable({ target: element }, true), false);
    assert.equal(create.mock.callCount(), 0);
    assert.equal(main.runtime, null);
    service.dispose();
  });

  it("rejects non-Boolean passive replacement capability answers", () => {
    const item = {
      getTitle: () => "Custom document",
      getElement: () => document.createElement("div"),
    };
    const pane = lumine.workspace.getCenter().getActivePane();
    pane.addItem(item);
    pane.activateItem(item);
    const service = main.consumeSearchAdapter({
      handlesItem: () => true,
      canReplaceItem: () => "yes",
      getAdapterForItem() {},
    });
    assert.throws(
      () => main.isSearchAvailable({ target: lumine.workspace.element }, true),
      TypeError,
    );
    service.dispose();
  });

  it("requires a passive item matcher and an item-specific adapter factory", () => {
    assert.throws(() => main.consumeSearchAdapter({ getActiveAdapter() {} }), TypeError);
    assert.throws(() => main.consumeSearchAdapter({ handlesItem: () => true }), TypeError);
    assert.throws(
      () =>
        main.consumeSearchAdapter({
          handlesItem: () => true,
          getAdapterForItem() {},
          canReplaceItem: true,
        }),
      TypeError,
    );
    assert.deepEqual(main.searchAdapterServices, []);
  });

  it("uses the same passive matching contract before and after constructing the runtime", (t) => {
    const { Disposable } = require("lumine");
    const element = document.createElement("div");
    const item = { getTitle: () => "Searchable document", getElement: () => element };
    const pane = lumine.workspace.getCenter().getActivePane();
    pane.addItem(item);
    pane.activateItem(item);
    const unrelated = t.mock.fn(() => {
      throw new Error("Wrong adapter");
    });
    const first = main.consumeSearchAdapter({
      handlesItem: () => false,
      getAdapterForItem: unrelated,
    });
    const adapter = {
      canReplace: true,
      search() {},
      getResultCount: () => 0,
      getCurrentResultIndex: () => -1,
      onDidUpdate: () => new Disposable(),
      onDidChangeCurrentResult: () => new Disposable(),
    };
    const mockResult = adapter;
    const create = t.mock.fn(() => mockResult);
    const matching = main.consumeSearchAdapter({
      handlesItem: (candidate) => candidate === item,
      canReplaceItem: () => true,
      getAdapterForItem: create,
    });
    assert.equal(lumine.commands.canDispatch(element, "search-panel:find-next-selected"), true);
    assert.equal(create.mock.callCount(), 0);
    main.createFindView();
    assert.equal(lumine.commands.canDispatch(element, "search-panel:find-next-selected"), true);
    assert.equal(unrelated.mock.callCount(), 0);
    assert.equal(create.mock.callCount(), 1);
    matching.dispose();
    first.dispose();
  });

  it("rejects non-Boolean passive adapter answers", () => {
    const item = {
      getTitle: () => "Custom document",
      getElement: () => document.createElement("div"),
    };
    const pane = lumine.workspace.getCenter().getActivePane();
    pane.addItem(item);
    pane.activateItem(item);
    const service = main.consumeSearchAdapter({
      handlesItem: () => Promise.resolve(true),
      getAdapterForItem() {},
    });
    assert.throws(() => main.isSearchAvailable({ target: lumine.workspace.element }), TypeError);
    service.dispose();
  });

  it("requires an entered pattern only for commands which cannot derive one from the document", async (t) => {
    const editor = await lumine.workspace.open();
    editor.setText("a word");
    const target = editor.getElement();
    const commands = [
      "find-next",
      "find-previous",
      "find-all",
      "replace-next",
      "replace-previous",
      "replace-current",
      "replace-all",
    ];
    for (const command of commands)
      assert.equal(lumine.commands.canDispatch(target, `search-panel:${command}`), false);
    for (const command of [
      "find-next-selected",
      "find-previous-selected",
      "use-selection-as-find-pattern",
      "use-selection-as-replace-pattern",
    ])
      assert.equal(lumine.commands.canDispatch(target, `search-panel:${command}`), true);
    main.createFindView();
    lumine.config.set("search-panel.liveSearchMinimumCharacters", 3);
    main.findView.findEditor.setText("a");
    assert.equal(main.findModel.markers.length, 0);
    const read = t.mock.method(main.findView.findEditor, "getText");
    for (const command of commands)
      assert.equal(lumine.commands.canDispatch(target, `search-panel:${command}`), true);
    assert.equal(read.mock.callCount(), 0);
    await lumine.commands.dispatch(target, "search-panel:find-next");
    assert.equal(editor.getSelectedText(), "a");
    main.findView.findEditor.setText("");
    for (const command of commands)
      assert.equal(lumine.commands.canDispatch(target, `search-panel:${command}`), false);
  });

  it("invalidates workspace command state when the shared find field crosses the empty boundary", async (t) => {
    await lumine.workspace.open();
    main.createProjectFindView();
    await globalThis.flushMicrotasks();
    const changed = t.mock.fn();
    const subscription = lumine.commands.onDidChange(changed);
    main.projectFindView.findEditor.setText("a");
    globalThis.assertCalledWith(changed, undefined);
    assert.equal(
      lumine.commands.canDispatch(lumine.workspace.element, "search-panel:find-next"),
      true,
    );
    changed.mock.resetCalls();
    main.projectFindView.findEditor.setText("ab");
    assert.equal(changed.mock.callCount(), 0);
    main.projectFindView.findEditor.setText("");
    globalThis.assertCalledWith(changed, undefined);
    subscription.dispose();
  });

  it("handles Focus Next Pane exactly once from either search panel", async (t) => {
    await lumine.commands.dispatch(lumine.workspace.getElement(), "search-panel:show");
    const focus = t.mock.method(lumine.workspace.getElement(), "focus", () => {});
    const next = t.mock.method(
      lumine.workspace.getCenter().paneContainer,
      "activateNextPane",
      () => {},
    );
    for (const getView of [
      () => main.findView,
      () => {
        main.createProjectFindView();
        return main.projectFindView;
      },
    ]) {
      focus.mock.resetCalls();
      await lumine.commands.dispatch(getView().findEditor.getElement(), "window:focus-next-pane");
      assert.equal(focus.mock.callCount(), 1);
      assert.equal(next.mock.callCount(), 0);
    }
  });

  it("resolves a captured file context instead of the main editor and respects an explicit empty context", async (t) => {
    const root = process.cwd();
    const getPathsResult = [root];
    t.mock.method(lumine.project, "getPaths", () => getPathsResult);
    const editor = await lumine.workspace.open();
    editor.getBuffer().setPath(path.join(root, "first", "a.txt"));
    const other = lumine.workspace.buildTextEditor();
    other.getBuffer().setPath(path.join(root, "second", "b.txt"));
    const { searchDirectoriesForEvent } = require("../../lib/command-context");
    const target = document.createElement("button");
    try {
      const event = { target, context: { fileEditor: other } };
      const selection = { getEntryForTarget: () => null };
      assert.deepEqual(searchDirectoriesForEvent(event, selection), [path.join(root, "second")]);
      assert.deepEqual(searchDirectoriesForEvent({ target, context: {} }), []);
      selection.getEntryForTarget = () => ({ path: null, kind: "synthetic-root" });
      assert.deepEqual(searchDirectoriesForEvent(event, selection), []);
    } finally {
      other.destroy();
    }
  });

  it("uses the most specific project root for the clicked tree path", (t) => {
    const command = "search-panel:project-show-in-current-directory";
    const root = path.join(process.cwd(), "project");
    const nestedRoot = path.join(root, "nested");
    const getPathsResult2 = [root, nestedRoot];
    t.mock.method(lumine.project, "getPaths", () => getPathsResult2);
    const { searchDirectoriesForEvent } = require("../../lib/command-context");
    const { formatDirectories, parsePathQuery } = require("../../lib/path-query");
    const target = document.createElement("button");
    lumine.workspace.getElement().append(target);
    const entry = { path: path.join(nestedRoot, "![special], {folder}"), kind: "directory" };
    const selection = {
      getEntryForTarget: (candidate) => (candidate === target ? entry : null),
      getSelectionSnapshot: () => ({ entries: [{ path: root, kind: "directory" }] }),
    };
    const registration = lumine.packages.serviceHub.provide(
      "tree-view.selection",
      "1.0.0",
      selection,
    );
    try {
      assert.equal(lumine.commands.canDispatch(target, command), true);
      const directories = searchDirectoriesForEvent({ target }, selection);
      assert.deepEqual(directories, [entry.path]);
      assert.deepEqual(
        parsePathQuery(formatDirectories(directories), [root, nestedRoot]).pathScopes,
        [
          {
            kind: "literal-directory",
            rootPath: nestedRoot,
            relativePath: "![special], {folder}",
          },
        ],
      );
      entry.path = nestedRoot;
      assert.deepEqual(searchDirectoriesForEvent({ target }, selection), [nestedRoot]);
      entry.path = `${root}-sibling`;
      assert.equal(lumine.commands.canDispatch(target, command), false);
      assert.equal(main.runtime, null);
    } finally {
      registration.dispose();
      target.remove();
    }
  });

  it("keeps the current search target when an incoming provider fails during registration", (t) => {
    const root = path.join(process.cwd(), "project");
    t.mock.method(lumine.project, "getPaths", () => [root]);
    const target = document.createElement("button");
    lumine.workspace.getElement().append(target);
    t.after(() => target.remove());
    const provider = main.consumeTreeViewSelection({
      getEntryForTarget: () => ({ path: root, kind: "directory" }),
    });
    t.after(() => provider.dispose());
    const failure = new Error("Cannot refresh commands");
    const refresh = t.mock.method(lumine.commands, "invalidateAvailability", () => {
      throw failure;
    });
    try {
      assert.throws(
        () =>
          main.consumeTreeViewSelection({
            getEntryForTarget: () => ({ kind: "synthetic-root", path: null }),
          }),
        (error) => error === failure,
      );
    } finally {
      refresh.mock.restore();
    }
    assert.equal(
      lumine.commands.canDispatch(target, "search-panel:project-show-in-current-directory"),
      true,
    );
    assert.equal(main.runtime, null);
  });

  it("ignores a tree subscription released after a new search activation", async () => {
    const old = main.consumeTreeViewSelection({});
    await lumine.packages.deactivatePackage("search-panel");
    main = (await lumine.packages.activatePackage("search-panel")).mainModule;
    const current = {};
    const registration = main.consumeTreeViewSelection(current);
    try {
      old.dispose();
      assert.equal(main.treeViewSelection, current);
    } finally {
      registration.dispose();
    }
    assert.equal(main.treeViewSelection, null);
  });

  it("keeps the connected tree provider when an independent registration is withdrawn", (t) => {
    const command = "search-panel:project-show-in-current-directory";
    const root = path.join(process.cwd(), "project");
    const getPathsResult3 = [root];
    t.mock.method(lumine.project, "getPaths", () => getPathsResult3);
    const target = document.createElement("button");
    lumine.workspace.getElement().append(target);
    const selection = {
      getEntryForTarget: (candidate) =>
        candidate === target ? { path: root, kind: "directory" } : null,
      getSelectionSnapshot: () => ({ entries: [] }),
    };
    const hub = lumine.packages.serviceHub;
    const first = hub.provide("tree-view.selection", "1.0.0", selection);
    const second = hub.provide("tree-view.selection", "1.0.0", selection);
    try {
      first.dispose();
      assert.equal(lumine.commands.canDispatch(target, command), true);
      second.dispose();
      assert.equal(lumine.commands.canDispatch(target, command), false);
    } finally {
      first.dispose();
      second.dispose();
      target.remove();
    }
  });
});
