const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const { CompositeDisposable, Disposable } = require("lumine");

describe("Search adapter shortcut scope", () => {
  let main, subscriptions;
  const primary = process.platform === "darwin" ? "cmd" : "ctrl";

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage("search-panel")).mainModule;
    subscriptions = new CompositeDisposable();
  });

  afterEach(async () => {
    subscriptions.dispose();
    await lumine.packages.deactivatePackage("search-panel");
    await lumine.workspace.discardEditorWindows();
  });

  function createItem(title = "Searchable document", document = globalThis.document) {
    const element = document.createElement("div");
    const content = document.createElement("span");
    const input = document.createElement("input");
    element.append(content, input);
    return { getTitle: () => title, getElement: () => element, content, input };
  }

  function activate(item, container = lumine.workspace.getCenter()) {
    const pane = container.getActivePane();
    pane.addItem(item);
    pane.activateItem(item);
    return pane;
  }

  function register(t, item) {
    const adapter = {
      canReplace: false,
      search: t.mock.fn(),
      getResultCount: () => 2,
      getCurrentResultIndex: () => -1,
      selectNext: t.mock.fn(
        ((value) => () => {
          return value;
        })({ found: true, wrapped: null }),
      ),
      selectPrevious: t.mock.fn(
        ((value) => () => {
          return value;
        })({ found: true, wrapped: null }),
      ),
      onDidUpdate: () => new Disposable(),
      onDidChangeCurrentResult: () => new Disposable(),
      deactivate: t.mock.fn(),
    };
    const mockResult = adapter;
    const factory = t.mock.fn(() => mockResult);
    const edge = main.consumeSearchAdapter({
      handlesItem: (candidate) => candidate === item,
      canReplaceItem: () => false,
      getAdapterForItem: factory,
    });
    subscriptions.add(edge);
    return { adapter, factory, edge };
  }

  function key(target, keystroke) {
    lumine.keymaps.handleKeyboardEvent(
      lumine.keymaps.constructor.buildKeydownEvent(keystroke, { target }),
    );
  }

  function bindings(target, keystrokes) {
    return lumine.keymaps
      .findKeyBindings({ target, keystrokes })
      .filter(({ command }) => command.startsWith("search-panel:"));
  }

  it("keeps passive adapter availability cold until the search runtime is needed", (t) => {
    const item = createItem();
    activate(item);
    const { factory } = register(t, item);
    const ensure = t.mock.method(main, "ensureRuntime");

    assert.equal(
      lumine.commands.canDispatch(item.content, "search-panel:find-next-selected"),
      true,
    );
    assert.equal(lumine.commands.canDispatch(item.content, "search-panel:find-next"), false);
    assert.equal(item.getElement().hasAttribute("data-search-target"), false);
    assert.deepEqual(bindings(item.content, "f3"), []);
    assert.equal(factory.mock.callCount(), 0);
    assert.equal(ensure.mock.callCount(), 0);
    assert.equal(main.runtime, null);

    main.createFindView();

    assert.deepEqual(
      factory.mock.calls.map((call) => call.arguments),
      [[item]],
    );
    assert.equal(item.getElement().hasAttribute("data-search-target"), true);
  });

  it("navigates and clears through the shared scope from adapter content and toolbar inputs", (t) => {
    const item = createItem();
    activate(item);
    const { adapter } = register(t, item);
    main.createFindView();
    main.findView.findEditor.setText("needle");

    key(item.content, "f3");
    key(item.input, "shift-f3");

    assert.deepEqual(
      adapter.selectNext.mock.calls.map((call) => call.arguments),
      [[{ mode: "zone" }]],
    );
    assert.deepEqual(
      adapter.selectPrevious.mock.calls.map((call) => call.arguments),
      [[{ mode: "zone" }]],
    );
    assert.equal(main.findView.findEditor.getText(), "needle");
    key(item.content, `${primary}-f3`);
    assert.equal(main.findView.findEditor.getText(), "");
    assert.equal(lumine.commands.canDispatch(item.content, "search-panel:find-next"), false);
  });

  it("does not extend adapter shortcuts to the workspace or unrelated inputs", (t) => {
    const item = createItem();
    activate(item);
    const { adapter } = register(t, item);
    main.createFindView();
    main.findView.findEditor.setText("needle");
    const unrelated = document.createElement("input");
    lumine.workspace.getElement().appendChild(unrelated);
    subscriptions.add(new Disposable(() => unrelated.remove()));
    const mini = lumine.workspace.buildTextEditor({ mini: true });
    lumine.workspace.getElement().appendChild(mini.getElement());
    subscriptions.add(new Disposable(() => mini.destroy()));

    for (const target of [lumine.workspace.getElement(), unrelated, mini.getElement()]) {
      assert.deepEqual(bindings(target, "f3"), []);
      assert.deepEqual(bindings(target, "shift-f3"), []);
      assert.deepEqual(bindings(target, `${primary}-f3`), []);
      key(target, "f3");
      key(target, "shift-f3");
      key(target, `${primary}-f3`);
    }

    assert.equal(adapter.selectNext.mock.callCount(), 0);
    assert.equal(adapter.selectPrevious.mock.callCount(), 0);
    assert.equal(main.findView.findEditor.getText(), "needle");
    assert.deepEqual(bindings(item.content, "f4"), []);
    assert.deepEqual(bindings(item.content, "shift-f4"), []);
    assert.equal(lumine.commands.canDispatch(item.content, "search-panel:replace-current"), false);
  });

  it("moves the scope with the active adapter item and removes it for ordinary editors", async (t) => {
    const first = createItem("First document");
    const second = createItem("Second document");
    const pane = activate(first);
    register(t, first);
    register(t, second);
    main.createFindView();

    assert.equal(first.getElement().hasAttribute("data-search-target"), true);
    assert.equal(second.getElement().hasAttribute("data-search-target"), false);
    activate(second);
    assert.equal(first.getElement().hasAttribute("data-search-target"), false);
    assert.equal(second.getElement().hasAttribute("data-search-target"), true);
    await lumine.workspace.open();
    assert.equal(second.getElement().hasAttribute("data-search-target"), false);
    pane.activateItem(first);
    assert.equal(first.getElement().hasAttribute("data-search-target"), true);
  });

  it("retains an overlapping provider and releases the scope when the last edge disappears", (t) => {
    const item = createItem();
    activate(item);
    const first = register(t, item);
    const second = register(t, item);
    main.createFindView();

    first.edge.dispose();
    assert.ok(first.adapter.deactivate.mock.callCount() > 0);
    assert.ok(second.factory.mock.calls.some((call) => isDeepStrictEqual(call.arguments, [item])));
    assert.equal(item.getElement().hasAttribute("data-search-target"), true);
    second.edge.dispose();
    assert.equal(item.getElement().hasAttribute("data-search-target"), false);
    assert.deepEqual(bindings(item.content, "f3"), []);
    register(t, item);
    assert.equal(item.getElement().hasAttribute("data-search-target"), true);
  });

  it("keeps a transferred item's scope until both window leases have been released", () => {
    const item = createItem();
    const source = main.markSearchTarget(item);
    const destination = main.markSearchTarget(item);
    subscriptions.add(source, destination);

    source.dispose();
    source.dispose();
    assert.equal(item.getElement().hasAttribute("data-search-target"), true);
    destination.dispose();
    assert.equal(item.getElement().hasAttribute("data-search-target"), false);
  });

  it("releases the scope on package deactivation and reacquires it after reactivation", async (t) => {
    const item = createItem();
    activate(item);
    const first = register(t, item);
    main.createFindView();
    assert.equal(item.getElement().hasAttribute("data-search-target"), true);

    await lumine.packages.deactivatePackage("search-panel");
    assert.equal(item.getElement().hasAttribute("data-search-target"), false);
    first.edge.dispose();
    main = (await lumine.packages.activatePackage("search-panel")).mainModule;
    register(t, item);
    assert.equal(item.getElement().hasAttribute("data-search-target"), false);
    main.createFindView();
    assert.equal(item.getElement().hasAttribute("data-search-target"), true);
  });

  it("owns the scope independently in an additional editor window", async (t) => {
    const first = createItem("Main document");
    activate(first);
    const extra = await lumine.workspace.openEditorWindow({ show: false });
    const second = createItem("Window document", extra.getDocument());
    const container = extra.getEditorContainer();
    const pane = activate(second, container);
    const other = createItem("Unsearchable document", extra.getDocument());
    const firstProvider = register(t, first);
    const secondProvider = register(t, second);
    main.createFindView();
    main.getWindowFind(extra).createView();

    assert.equal(first.getElement().hasAttribute("data-search-target"), true);
    assert.equal(second.getElement().hasAttribute("data-search-target"), true);
    activate(other, container);
    assert.equal(first.getElement().hasAttribute("data-search-target"), true);
    assert.equal(second.getElement().hasAttribute("data-search-target"), false);
    pane.activateItem(second);
    assert.equal(second.getElement().hasAttribute("data-search-target"), true);
    secondProvider.edge.dispose();
    assert.equal(first.getElement().hasAttribute("data-search-target"), true);
    assert.equal(second.getElement().hasAttribute("data-search-target"), false);
    firstProvider.edge.dispose();
    assert.equal(first.getElement().hasAttribute("data-search-target"), false);
  });
});
