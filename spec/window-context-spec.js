const { CompositeDisposable, Emitter } = require("lumine");

describe("document find panels in editor windows", () => {
  let subscriptions;

  beforeEach(async () => {
    jasmine.useRealClock();
    jasmine.attachToDOM(lumine.workspace.getElement());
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

  it("uses the supplied window for options, visibility, search, events and commands", async () => {
    const workspace = lumine.workspace;
    const mainWindow = workspace.getMainWindow();
    const first = await workspace.open();
    first.setText("alpha alpha");
    const extra = await workspace.openEditorWindow({ show: false });
    const second = workspace.buildTextEditor();
    second.setText("beta beta beta");
    extra.getEditorContainer().getActivePane().activateItem(second, { activatePane: true });

    const control = getControl();
    const changed = jasmine.createSpy("window visibility");
    const changedOption = jasmine.createSpy("window option");
    const updated = jasmine.createSpy("window results");
    subscriptions.add(
      control.onDidChangeFindVisibility(changed, extra),
      control.onDidChangeFindOptions(changedOption, extra),
      control.onDidUpdate(updated, extra),
    );
    control.showFind();
    control.showReplace(extra);
    expect(control.isFindVisible(mainWindow)).toBe(true);
    expect(control.isFindVisible(extra)).toBe(true);
    expect(changed).toHaveBeenCalledOnceWith(true);
    expect(mainWindow.getElement().classList.contains("find-visible")).toBe(true);
    expect(extra.getElement().classList.contains("find-visible")).toBe(true);

    await control.search("alpha");
    updated.calls.reset();
    changedOption.calls.reset();
    await control.search("beta", undefined, extra);
    expect(updated).toHaveBeenCalledWith(extra);
    expect(changedOption).toHaveBeenCalledWith({ findPattern: "beta" });
    expect(control.getFindOptions().findPattern).toBe("alpha");
    expect(control.getFindOptions(extra).findPattern).toBe("beta");
    expect(control.getSearchState().count).toBe(2);
    expect(control.getSearchState(extra).count).toBe(3);
    await lumine.commands.dispatch(second.getElement(), "search-panel:find-next");
    expect(second.getSelectedText()).toBe("beta");

    const localFocus = spyOn(extra.getElement(), "focus").and.callThrough();
    const mainFocus = spyOn(mainWindow.getElement(), "focus").and.callThrough();
    control.hideFind(extra);
    expect(localFocus).toHaveBeenCalled();
    expect(mainFocus).not.toHaveBeenCalled();
    expect(changed.calls.allArgs()).toEqual([[true], [false]]);
    expect(control.isFindVisible(extra)).toBe(false);
    expect(control.isFindVisible()).toBe(true);
    expect(mainWindow.getElement().classList.contains("find-visible")).toBe(true);
    expect(extra.getElement().classList.contains("find-visible")).toBe(false);
  });

  it("keeps explicitly scoped adapter lookups independent across editor windows", async () => {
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
    const mainUpdated = jasmine.createSpy("main results");
    const extraUpdated = jasmine.createSpy("auxiliary results");
    subscriptions.add(
      control.onDidUpdate(mainUpdated, workspace.getMainWindow()),
      control.onDidUpdate(extraUpdated, extra),
    );

    const pendingMain = control.search("first");
    const pendingExtra = control.search("second", undefined, extra);
    try {
      expect(control.getSearchState().pending).toBe(true);
      expect(control.getSearchState(extra).pending).toBe(true);
      mainUpdated.calls.reset();
      extraUpdated.calls.reset();
      second.resolve();
      await pendingExtra;
      expect(extraUpdated).toHaveBeenCalledWith(extra);
      expect(mainUpdated).not.toHaveBeenCalled();
      expect(control.getSearchState(extra)).toEqual({
        count: 3,
        pending: false,
        complete: true,
        markerCount: 0,
        error: null,
      });
      expect(control.getSearchState().pending).toBe(true);
    } finally {
      first.resolve();
      second.resolve();
      await Promise.all([pendingMain, pendingExtra]);
    }
    expect(mainUpdated).toHaveBeenCalled();
    expect(control.getSearchState().count).toBe(2);
  });

  it("keeps local patterns and replacement targets while another window is active", async () => {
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
    expect(main.findPanel.isVisible()).toBe(true);
    expect(remote.panel.isVisible()).toBe(true);
    expect(remote.view.element.ownerDocument).toBe(extra.getDocument());
    main.findView.search("alpha");
    remote.view.search("beta");
    expect(main.findModel.getEditor()).toBe(first);
    expect(remote.model.getEditor()).toBe(second);
    expect(main.findOptions.findPattern).toBe("alpha");
    expect(remote.options.findPattern).toBe("beta");
    await lumine.commands.dispatch(first.getElement(), "search-panel:find-next");
    expect(first.getSelectedText()).toBe("alpha");
    await lumine.commands.dispatch(second.getElement(), "search-panel:find-next");
    expect(second.getSelectedText()).toBe("beta");
    const focus = spyOn(extra.getElement(), "focus").and.callThrough();
    await lumine.commands.dispatch(remote.view.element, "window:focus-next-pane");
    expect(focus).toHaveBeenCalled();
    await workspace.attachWindow(extra);
    expect(main.windowFinds.has(extra)).toBe(false);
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
    expect(lumine.commands.canDispatch(first.getElement(), "search-panel:find-next")).toBeTrue();
    expect(lumine.commands.canDispatch(second.getElement(), "search-panel:find-next")).toBeFalse();
    remote.view.findEditor.setText("other");
    main.findView.findEditor.setText("");
    expect(lumine.commands.canDispatch(first.getElement(), "search-panel:find-next")).toBeFalse();
    expect(lumine.commands.canDispatch(second.getElement(), "search-panel:find-next")).toBeTrue();
  });
});
