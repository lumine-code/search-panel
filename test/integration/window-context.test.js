const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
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

  for (const detached of [false, true]) {
    it(`scans each dense document revision once in the ${detached ? "detached" : "main"} window`, async (t) => {
      const workspace = lumine.workspace;
      const owner = detached
        ? await workspace.openEditorWindow({ show: false })
        : workspace.getMainWindow();
      const pane = owner.getEditorContainer().getActivePane();
      const first = workspace.buildTextEditor();
      const second = workspace.buildTextEditor();
      first.setText("hit here");
      second.setText("hit ".repeat(1500));
      pane.activateItem(first, { activatePane: true });
      const control = getControl();
      control.showFind(owner);
      await control.search("hit", {}, owner);
      const scan = t.mock.method(second.getBuffer(), "createSearch");
      for (const visible of [true, false]) {
        if (!visible) control.hideFind(owner);
        pane.activateItem(second, { activatePane: true });
        assert.equal(control.getSearchState(owner).count, 1500);
        assert.equal(scan.mock.callCount(), 1, "an unchanged return reuses the first scan");
        pane.activateItem(first);
        assert.equal(control.getSearchState(owner).count, 1);
        assert.equal(control.resultsMarkerLayerForTextEditor(second).getMarkerCount(), 0);
      }
      second.getBuffer().insert([0, 0], "hit ");
      pane.activateItem(second, { activatePane: true });
      assert.equal(control.getSearchState(owner).count, 1501);
      assert.equal(scan.mock.callCount(), 2, "an edit while hidden invalidates the first scan");
      pane.activateItem(first);
      assert.equal(control.resultsMarkerLayerForTextEditor(second).getMarkerCount(), 0);
    });
  }

  for (const action of ["navigate", "replace"]) {
    it(`does not finish a delayed ${action} in a newly activated tab`, async (t) => {
      const workspace = lumine.workspace;
      const first = await workspace.open();
      first.setText("hit here");
      const control = getControl();
      control.showFind();
      await control.search("hit");
      const main = lumine.packages.getActivePackage("search-panel").mainModule;
      const target = main.findView.target;
      const gate = Promise.withResolvers();
      t.mock.method(
        target,
        action === "replace" ? "replaceCurrentMatch" : "selectNext",
        () => gate.promise,
      );
      const pending =
        action === "replace"
          ? main.findView.replaceNext({ focusEditorAfter: true })
          : main.findView.findNext({ focusEditorAfter: true });
      const second = workspace.buildTextEditor();
      second.setText("hit in another tab");
      workspace.paneForItem(first).activateItem(second);
      const focus = t.mock.method(workspace.getElement(), "focus");
      const navigate = t.mock.method(main.findView, "navigate");
      gate.resolve({ found: true });
      await pending;
      assert.equal(navigate.mock.callCount(), 0);
      assert.equal(focus.mock.callCount(), 0);
      assert.equal(second.getSelectedText(), "");
    });
  }

  for (const [action, close] of [
    ["showFind", "hideFind"],
    ["showProjectFind", "hideProjectFind"],
  ]) {
    it(`keeps focus on a different control during ${close}`, async (t) => {
      const workspace = lumine.workspace.getElement();
      const editor = await lumine.workspace.open();
      const control = getControl();
      const outside = document.createElement("button");
      globalThis.attachToDOM(outside);
      control[action]();
      outside.focus();
      const focus = t.mock.method(workspace, "focus");
      control[close]();
      assert.equal(focus.mock.callCount(), 0);
      assert.ok(document.activeElement === outside);
      assert.equal(workspace.hasAttribute("data-find-visible"), false);
      control[action]();
      editor.getElement().focus();
      focus.mock.resetCalls();
      control[close]();
      assert.equal(focus.mock.callCount(), 0);
      assert.ok(editor.getElement().contains(document.activeElement));
    });

    it(`returns focus to the editor during ${close} from the field or body`, async () => {
      const editor = await lumine.workspace.open();
      const control = getControl();
      for (const blur of [false, true]) {
        control[action]();
        assert.ok(!editor.getElement().contains(document.activeElement));
        if (blur) {
          document.activeElement.blur();
          assert.ok(document.activeElement === document.body);
        }
        control[close]();
        assert.ok(editor.getElement().contains(document.activeElement));
      }
    });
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
    assert.deepEqual(globalThis.callArgs(changed), [[true]]);
    assert.equal(mainWindow.getElement().hasAttribute("data-find-visible"), true);
    assert.equal(extra.getElement().hasAttribute("data-find-visible"), true);

    await control.search("alpha");
    updated.mock.resetCalls();
    changedOption.mock.resetCalls();
    await control.search("beta", undefined, extra);
    globalThis.assertCalledWith(updated, extra);
    globalThis.assertCalledWith(changedOption, { findPattern: "beta" });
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
    assert.deepEqual(globalThis.callArgs(changed), [[true], [false]]);
    assert.equal(control.isFindVisible(extra), false);
    assert.equal(control.isFindVisible(), true);
    assert.equal(mainWindow.getElement().hasAttribute("data-find-visible"), true);
    assert.equal(extra.getElement().hasAttribute("data-find-visible"), false);
  });

  it("switches find modes without invalidating the workspace class tree", async () => {
    const root = lumine.workspace.getElement();
    await lumine.workspace.open();
    const control = getControl();
    control.showProjectFind();
    assert.ok(root.hasAttribute("data-find-visible"));
    assert.ok(!root.classList.contains("find-visible"));
    control.showFind();
    assert.equal(control.isProjectFindVisible(), false);
    assert.ok(root.hasAttribute("data-find-visible"));
    control.hideFind();
    assert.ok(!root.hasAttribute("data-find-visible"));
    control.showProjectFind();
    control.hideProjectFind();
    assert.ok(!root.hasAttribute("data-find-visible"));
  });

  it("falls back to plain text when the regex grammars are unavailable", async (t) => {
    await lumine.packages.activatePackage("language-text");
    const { grammars, packages } = lumine;
    const original = grammars.grammarForId.bind(grammars);
    t.mock.method(grammars, "grammarForId", (id) =>
      id === "source.regexp" || id === "source.regexp.replacement" ? undefined : original(id),
    );
    const control = getControl();
    control.showFind();
    control.showProjectFind();
    const main = packages.getActivePackage("search-panel").mainModule;
    main.findOptions.set({ useRegex: true });
    assert.equal(main.findOptions.useRegex, true);
    for (const view of [main.findView, main.projectFindView]) {
      assert.equal(view.findEditor.getGrammar().scopeName, "text.plain");
      assert.equal(view.replaceEditor.getGrammar().scopeName, "text.plain");
    }
  });

  for (const mode of ["day", "night"]) {
    it(`keeps project search buttons flat and distinguishable in One ${mode}`, async (t) => {
      lumine.config.set("theme.mode", mode);
      lumine.config.set("theme." + mode, [`one-${mode}-ui`, `one-${mode}-syntax`]);
      lumine.packages.loadPackage("one-theme");
      await lumine.themes.activateThemes();
      t.after(() => lumine.themes.deactivateThemes());
      const root = lumine.workspace.getElement();
      const control = getControl();
      control.showProjectFind();
      const buttons = root.querySelectorAll(".search-panel-project .btn-group > .btn");
      assert.ok(buttons.length > 0);
      for (const button of buttons) assert.equal(getComputedStyle(button).backgroundImage, "none");
      const option = root.querySelector(".search-panel-project .option-regex");
      const initial = getComputedStyle(option).backgroundColor;
      option.click();
      await globalThis.conditionPromise(() => getComputedStyle(option).backgroundColor !== initial);
      option.click();
      control.showFind();
      const regular = root.querySelector(".search-panel-editor .btn:not(.selected)");
      assert.match(getComputedStyle(regular).backgroundImage, /linear-gradient/);
    });
  }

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
      globalThis.assertCalledWith(extraUpdated, extra);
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
