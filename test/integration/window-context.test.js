const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const { CompositeDisposable, Emitter } = require("lumine");

describe("document find panels in editor windows", () => {
  let subscriptions;

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    await lumine.packages.activatePackage("search-panel");
    subscriptions = new CompositeDisposable();
  });
  afterEach(async () => {
    subscriptions.dispose();
    await lumine.packages.deactivatePackage("search-panel");
    await lumine.workspace.discardEditorWindows();
  });

  function getControl() {
    let control;
    subscriptions.add(
      lumine.packages.serviceHub.consume("search.control", "^2.0.0", (provided) => {
        control = provided;
      }),
    );
    return control;
  }

  it("uses the supplied window for options, visibility, search, events and commands", async (t) => {
    const workspace = lumine.workspace;
    const mainWindow = workspace.getMainWindow();
    const first = await workspace.open();
    first.setText("alpha alpha");
    const extra = await workspace.openEditorWindow({ show: false });
    const second = workspace.buildTextEditor();
    second.setText("beta beta beta");
    extra.getEditorContainer().getActivePane().activateItem(second, { activatePane: true });

    const control = getControl();
    const changed = t.mock.fn();
    const changedOption = t.mock.fn();
    const updated = t.mock.fn();
    subscriptions.add(
      control.onDidChangeFindVisibility(changed, extra),
      control.onDidChangeFindOptions(changedOption, extra),
      control.onDidUpdate(updated, extra),
    );
    control.showFind();
    control.showReplace(extra);
    assert.equal(control.isFindVisible(mainWindow), true);
    assert.equal(control.isFindVisible(extra), true);
    assert.deepEqual(
      changed.mock.calls.map((call) => call.arguments),
      [[true]],
    );
    assert.equal(mainWindow.getElement().classList.contains("find-visible"), true);
    assert.equal(extra.getElement().classList.contains("find-visible"), true);

    await control.search("alpha");
    updated.mock.resetCalls();
    changedOption.mock.resetCalls();
    await control.search("beta", undefined, extra);
    assert.ok(updated.mock.calls.some((call) => isDeepStrictEqual(call.arguments, [extra])));
    assert.ok(
      ((calls, expected) => calls.some((call) => isDeepStrictEqual(call.arguments, expected)))(
        changedOption.mock.calls,
        [{ findPattern: "beta" }],
      ),
    );
    assert.equal(control.getFindOptions().findPattern, "alpha");
    assert.equal(control.getFindOptions(extra).findPattern, "beta");
    assert.equal(control.getSearchState().count, 2);
    assert.equal(control.getSearchState(extra).count, 3);
    await lumine.commands.dispatch(second.getElement(), "search-panel:find-next");
    assert.equal(second.getSelectedText(), "beta");

    const localFocus = t.mock.method(extra.getElement(), "focus");
    const mainFocus = t.mock.method(mainWindow.getElement(), "focus");
    control.hideFind(extra);
    assert.ok(localFocus.mock.callCount() > 0);
    assert.equal(mainFocus.mock.callCount(), 0);
    assert.deepEqual(
      changed.mock.calls.map((call) => call.arguments),
      [[true], [false]],
    );
    assert.equal(control.isFindVisible(extra), false);
    assert.equal(control.isFindVisible(), true);
    assert.equal(mainWindow.getElement().classList.contains("find-visible"), true);
    assert.equal(extra.getElement().classList.contains("find-visible"), false);
  });

  it("keeps explicitly scoped adapter lookups independent across editor windows", async (t) => {
    const workspace = lumine.workspace;
    const extra = await workspace.openEditorWindow({ show: false });
    const adapters = new Map();
    function activateAdapter(window, count) {
      const element = window.getDocument().createElement("div");
      const item = { getElement: () => element, getTitle: () => "Searchable document" };
      const emitter = new Emitter();
      const gate = Promise.withResolvers();
      let pending = false;
      let resultCount = 0;
      const adapter = {
        async search() {
          pending = true;
          emitter.emit("update");
          await gate.promise;
          resultCount = count;
          pending = false;
          emitter.emit("update");
        },
        getResultCount: () => resultCount,
        isPending: () => pending,
        getCurrentResultIndex: () => -1,
        selectNext: () => ({ found: false, wrapped: null }),
        selectPrevious: () => ({ found: false, wrapped: null }),
        onDidUpdate: (callback) => emitter.on("update", callback),
        onDidChangeCurrentResult: (callback) => emitter.on("current", callback),
      };
      adapters.set(item, adapter);
      subscriptions.add(emitter);
      window.getEditorContainer().getActivePane().activateItem(item, { activatePane: true });
      return gate;
    }

    const first = activateAdapter(workspace.getMainWindow(), 2);
    const second = activateAdapter(extra, 3);
    subscriptions.add(
      lumine.packages.serviceHub.provide("search.adapter", "2.0.0", {
        handlesItem: (item) => adapters.has(item),
        getAdapterForItem: (item) => adapters.get(item),
      }),
    );
    const control = getControl();
    const mainUpdated = t.mock.fn();
    const extraUpdated = t.mock.fn();
    subscriptions.add(
      control.onDidUpdate(mainUpdated, workspace.getMainWindow()),
      control.onDidUpdate(extraUpdated, extra),
    );

    const pendingMain = control.search("first");
    const pendingExtra = control.search("second", undefined, extra);
    try {
      assert.equal(control.getSearchState().pending, true);
      assert.equal(control.getSearchState(extra).pending, true);
      mainUpdated.mock.resetCalls();
      extraUpdated.mock.resetCalls();
      second.resolve();
      await pendingExtra;
      assert.ok(extraUpdated.mock.calls.some((call) => isDeepStrictEqual(call.arguments, [extra])));
      assert.equal(mainUpdated.mock.callCount(), 0);
      assert.deepEqual(control.getSearchState(extra), {
        count: 3,
        pending: false,
        complete: true,
        markerCount: 0,
        error: null,
      });
      assert.equal(control.getSearchState().pending, true);
    } finally {
      first.resolve();
      second.resolve();
      await Promise.all([pendingMain, pendingExtra]);
    }
    assert.ok(mainUpdated.mock.callCount() > 0);
    assert.equal(control.getSearchState().count, 2);
  });

  it("keeps local patterns and replacement targets while another window is active", async (t) => {
    const workspace = lumine.workspace;
    const first = await workspace.open();
    first.setText("alpha alpha");
    const extra = await workspace.openEditorWindow({ show: false });
    const second = workspace.buildTextEditor();
    second.setText("beta beta");
    extra.getEditorContainer().getActivePane().activateItem(second, { activatePane: true });
    await lumine.commands.dispatch(first.getElement(), "search-panel:show");
    await lumine.commands.dispatch(second.getElement(), "search-panel:show");
    const main = lumine.packages.getActivePackage("search-panel").mainModule;
    const remote = main.windowFinds.get(extra);
    assert.equal(main.findPanel.isVisible(), true);
    assert.equal(remote.panel.isVisible(), true);
    assert.equal(remote.view.element.ownerDocument, extra.getDocument());
    main.findView.search("alpha");
    remote.view.search("beta");
    assert.equal(main.findModel.getEditor(), first);
    assert.equal(remote.model.getEditor(), second);
    assert.equal(main.findOptions.findPattern, "alpha");
    assert.equal(remote.options.findPattern, "beta");
    await lumine.commands.dispatch(first.getElement(), "search-panel:find-next");
    assert.equal(first.getSelectedText(), "alpha");
    await lumine.commands.dispatch(second.getElement(), "search-panel:find-next");
    assert.equal(second.getSelectedText(), "beta");
    const focus = t.mock.method(extra.getElement(), "focus");
    await lumine.commands.dispatch(remote.view.element, "window:focus-next-pane");
    assert.ok(focus.mock.callCount() > 0);
    await workspace.attachWindow(extra);
    assert.equal(main.windowFinds.has(extra), false);
  });

  it("checks the invoking window's current pattern instead of the main find field", async () => {
    const workspace = lumine.workspace;
    const first = await workspace.open();
    const extra = await workspace.openEditorWindow({ show: false });
    const second = workspace.buildTextEditor();
    extra.getEditorContainer().getActivePane().activateItem(second, { activatePane: true });
    await lumine.commands.dispatch(first.getElement(), "search-panel:show");
    await lumine.commands.dispatch(second.getElement(), "search-panel:show");
    const main = lumine.packages.getActivePackage("search-panel").mainModule;
    const remote = main.windowFinds.get(extra);
    main.findView.findEditor.setText("main");
    assert.equal(lumine.commands.canDispatch(first.getElement(), "search-panel:find-next"), true);
    assert.equal(lumine.commands.canDispatch(second.getElement(), "search-panel:find-next"), false);
    remote.view.findEditor.setText("other");
    main.findView.findEditor.setText("");
    assert.equal(lumine.commands.canDispatch(first.getElement(), "search-panel:find-next"), false);
    assert.equal(lumine.commands.canDispatch(second.getElement(), "search-panel:find-next"), true);
  });
});
