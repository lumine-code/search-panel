const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { TextBuffer } = require("lumine");

describe("Project search result publication boundaries", () => {
  let main, view, directory, originalPaths, a, b, pending, openedEditors;
  const deferred = () => {
    let resolve;
    const promise = new Promise((done) => (resolve = done));
    return { promise, resolve };
  };
  beforeEach(async () => {
    for (const name of ["openPath", "openExternal", "openApplication", "showItemInFolder"])
      spyOn(lumine.shell, name).and.resolveTo();
    spyOn(lumine.application, "openWindow").and.resolveTo();
    await lumine.packages.activatePackage("language-regex");
    originalPaths = lumine.project.getPaths();
    directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "project-results-")));
    a = path.join(directory, "a.txt");
    b = path.join(directory, "b.txt");
    fs.writeFileSync(a, "Alpha\n");
    fs.writeFileSync(b, "Beta\n");
    lumine.project.setPaths([directory]);
    main = (await lumine.packages.activatePackage("search-panel")).mainModule;
    main.createProjectFindView();
    view = main.projectFindView;
    view.model.getFindOptions().set({ useRegex: false });
    pending = [];
    openedEditors = new Set();
    jasmine.attachToDOM(lumine.views.getView(lumine.workspace));
  });
  afterEach(async () => {
    for (const operation of pending) operation.resolve();
    await Promise.resolve();
    await lumine.packages.deactivatePackage("search-panel");
    for (const editor of openedEditors) {
      if (editor.isDestroyed()) continue;
      const pane = lumine.workspace.paneForItem(editor);
      if (pane) await pane.destroyItem(editor, true);
      else editor.destroy();
      if (!editor.isDestroyed()) throw Error("Fixture editor must close before removing its files");
    }
    await lumine.workspace.discardEditorWindows();
    lumine.project.setPaths(originalPaths);
    await lumine.fileWatchClient.settlePendingTeardown();
    const relative = path.relative(fs.realpathSync(os.tmpdir()), fs.realpathSync(directory));
    if (
      !relative ||
      path.isAbsolute(relative) ||
      relative === ".." ||
      relative.startsWith(`..${path.sep}`)
    )
      throw Error("Fixture escaped its owned temporary root");
    await fs.promises.rm(directory, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    });
  });
  it("keeps the newer real scan when queued callbacks and completion from the old scan arrive", async () => {
    const scan = lumine.workspace.scan.bind(lumine.workspace);
    const calls = [];
    spyOn(lumine.workspace, "scan").and.callFake((regex, options, callback) => {
      const completed = deferred(),
        gate = deferred(),
        queued = [];
      pending.push(gate);
      const native = scan(
        regex,
        {
          ...options,
          onPathsSearched: (count) => queued.push(() => options.onPathsSearched(count)),
        },
        (...args) => queued.push(() => callback(...args)),
      );
      const promise = native.then(async (message) => {
        completed.resolve();
        await gate.promise;
        for (const deliver of queued) deliver();
        return message;
      });
      promise.cancel = () => native.cancel();
      calls.push({ completed, gate, promise });
      return promise;
    });
    const first = view.model.search("Alpha", "a.txt", "");
    await calls[0].completed.promise;
    const second = view.model.search("Beta", "b.txt", "");
    await calls[1].completed.promise;
    calls[0].gate.resolve();
    await first;
    expect(view.model.getPaths()).toEqual([]);
    expect(view.model.inProgressSearchPromise).toBe(calls[1].promise);
    calls[1].gate.resolve();
    await second;
    expect(view.model.getPaths()).toEqual([b]);
  });

  it("reruns the latest confirmation when case sensitivity changes while the results pane opens", async () => {
    view.findEditor.setText("alpha");
    view.pathsEditor.setText("a.txt");
    view.model.getFindOptions().set({ caseSensitive: false });
    await view.confirm();
    expect(view.model.getMatchCount()).toBe(1);

    const opening = deferred();
    pending.push(opening);
    const show = spyOn(view, "showResultPane").and.returnValue(opening.promise);
    const scan = spyOn(lumine.workspace, "scan").and.callThrough();
    view.toggleCaseOption();
    const confirm = view.confirm();
    expect(show).toHaveBeenCalledTimes(2);
    opening.resolve();
    await confirm;

    expect(view.model.getFindOptions().caseSensitive).toBeTrue();
    expect(scan).toHaveBeenCalledTimes(1);
    expect(view.model.getMatchCount()).toBe(0);

    await view.confirm();
    expect(scan).toHaveBeenCalledTimes(1);
  });

  it("uses the current row count to append expanded and collapsed file results in stream order", async () => {
    fs.writeFileSync(b, "Alpha\n");
    view.findEditor.setText("Alpha");
    const pane = await view.showResultPane();
    const results = pane.refs.resultsView;
    pane.collapseAllResults();
    const countEarlierRows = spyOn(results, "getRowCountBefore").and.callThrough();
    const subscription = view.model.onDidAddResult(() => {
      if (view.model.getPathCount() === 1) results.expandResult();
    });

    try {
      await view.confirm();

      const [first, second] = view.model.getPaths();
      expect([first, second].sort()).toEqual([a, b]);
      expect(results.rowGroupLengths).toEqual([2, 1]);
      expect(results.resultRows.map((row) => row.group.result.filePath)).toEqual([
        first,
        first,
        second,
      ]);
      expect(countEarlierRows.calls.allArgs()).toEqual([[0]]);
    } finally {
      subscription.dispose();
    }
  });

  it("keeps project-field subscriptions alive after preserving an actual results tab", async () => {
    view.findEditor.setText("Alpha");
    view.pathsEditor.setText("a.txt");
    await view.search({});
    const pane = await view.showResultPane();
    await pane.dontOverrideTab();
    const publish = spyOn(view, "generateResultsMessage").and.callThrough();
    view.findEditor.setText("Beta");
    view.pathsEditor.setText("b.txt");
    await view.search({});
    expect(publish).toHaveBeenCalled();
    expect(pane.model.getPaths()).toEqual([a]);
    expect(view.model.getPaths()).toEqual([b]);
    const options = view.model.getFindOptions();
    const update = spyOn(view, "updateOptionViews").and.callThrough();
    await view.destroy();
    options.set({ caseSensitive: !options.caseSensitive });
    expect(update).not.toHaveBeenCalled();
  });
  it("disconnects its real native results observer when the Core pane closes", async () => {
    const NativeObserver = window.ResizeObserver;
    const observers = [];
    spyOn(window, "ResizeObserver").and.callFake(function (callback) {
      const observer = new NativeObserver(callback);
      spyOn(observer, "disconnect").and.callThrough();
      observers.push(observer);
      return observer;
    });
    const item = await view.showResultPane();
    const pane = lumine.workspace.paneForItem(item);
    expect(observers.length).toBeGreaterThan(0);
    await pane.destroyItem(item, true);
    await item.destruction;
    for (const observer of observers) expect(observer.disconnect).toHaveBeenCalled();
  });
  it("renders a real invalid regex error as text", async () => {
    view.model.getFindOptions().set({ useRegex: true });
    view.findEditor.setText("<b>x</b>[");
    await view.search({});
    expect(view.refs.descriptionLabel.classList.contains("text-error")).toBe(true);
    expect(view.refs.descriptionLabel.querySelector("b")).toBeNull();
    expect(view.refs.descriptionLabel.textContent).toContain("<b>x</b>");
  });
  async function selectedMatch() {
    fs.writeFileSync(a, "first\nsecond\nAlpha\nlast\n");
    view.findEditor.setText("Alpha");
    view.pathsEditor.setText("a.txt");
    await view.search({});
    const pane = await view.showResultPane();
    const results = pane.refs.resultsView;
    results.selectedRowIndex = results.resultRows.findIndex((row) => row.data.matches?.length);
    expect(results.selectedRowIndex).toBeGreaterThan(-1);
    return { pane, results };
  }
  for (const method of ["confirmResult", "openInNewTab"]) {
    it(`reveals the actual match row through ${method}`, async () => {
      const { results } = await selectedMatch();
      const editor = await lumine.workspace.open(a);
      openedEditors.add(editor);
      editor.foldBufferRange([
        [0, 0],
        [3, 0],
      ]);
      const unfold = spyOn(editor, "unfoldBufferRow").and.callThrough();
      await results[method]();
      expect(unfold).toHaveBeenCalledWith(2);
      expect(editor.getSelectedText()).toBe("Alpha");
    });

    it(`opens a new result in the detached results window through ${method}`, async () => {
      lumine.config.set("search-panel.projectSearchResultsPaneSplitDirection", "none");
      const { pane: item, results } = await selectedMatch();
      const workspace = lumine.workspace;
      const source = workspace.paneForItem(item);
      const auxiliary = await workspace.detachPane(source);
      workspace.getMainWindow().getEditorContainer().getActivePane().activate();

      await results[method]();

      const destination = workspace.paneForURI(a);
      const editor = destination?.itemForURI(a);
      if (editor) openedEditors.add(editor);
      expect(destination?.getContainer().getWindow()).toBe(auxiliary);
      expect(editor?.getSelectedText()).toBe("Alpha");
    });
  }

  it("uses the preview sibling in the results window instead of creating another split", async () => {
    lumine.config.set("search-panel.projectSearchResultsPaneSplitDirection", "none");
    const { pane: item, results } = await selectedMatch();
    const workspace = lumine.workspace;
    const source = workspace.paneForItem(item);
    const auxiliary = await workspace.detachPane(source);
    const sibling = source.splitLeft();
    lumine.config.set("search-panel.projectSearchResultsPaneSplitDirection", "right");

    await results.confirmResult({ pending: true });

    const editor = sibling.itemForURI(a);
    if (editor) openedEditors.add(editor);
    expect(auxiliary.getEditorContainer().getPanes().length).toBe(2);
    expect(editor?.getSelectedText()).toBe("Alpha");
  });

  for (const method of ["confirmResult", "openInNewTab"]) {
    it(`reuses the local match through ${method} when both windows have the file open`, async () => {
      lumine.config.set("search-panel.projectSearchResultsPaneSplitDirection", "none");
      const { pane: item, results } = await selectedMatch();
      const workspace = lumine.workspace;
      const source = workspace.paneForItem(item);
      const auxiliary = await workspace.detachPane(source);
      const mainPane = workspace.getMainWindow().getEditorContainer().getActivePane();
      const remote = await workspace.open(a, { pane: mainPane, opener: "text-editor" });
      openedEditors.add(remote);
      const sibling = source.splitLeft({ activate: false });
      const local = await workspace.open(a, {
        pane: sibling,
        opener: "text-editor",
        pending: method === "openInNewTab",
      });
      openedEditors.add(local);
      expect(local).not.toBe(remote);
      const remoteSelection = remote.getSelectedBufferRange();
      lumine.config.set("search-panel.projectSearchResultsPaneSplitDirection", "right");
      mainPane.activate();

      if (method === "confirmResult") await results.confirmResult({ pending: true });
      else await results.openInNewTab();

      expect(auxiliary.getEditorContainer().getActivePane()).toBe(sibling);
      expect(sibling.getActiveItem()).toBe(local);
      expect(auxiliary.getEditorContainer().getPanes()).toHaveSize(2);
      expect(local.getSelectedText()).toBe("Alpha");
      expect(sibling.getPendingItem()).toBeNull();
      expect(remote.getSelectedBufferRange().isEqual(remoteSelection)).toBe(true);
    });
  }

  it("opens a permanent background tab in its own window when the file is open only elsewhere", async () => {
    lumine.config.set("search-panel.projectSearchResultsPaneSplitDirection", "none");
    const { pane: item, results } = await selectedMatch();
    const workspace = lumine.workspace;
    const source = workspace.paneForItem(item);
    await workspace.detachPane(source);
    const mainPane = workspace.getMainWindow().getEditorContainer().getActivePane();
    const remote = await workspace.open(a, { pane: mainPane, opener: "text-editor" });
    openedEditors.add(remote);
    const remoteSelection = remote.getSelectedBufferRange();
    mainPane.activate();

    await results.openInNewTab();

    const local = source.itemForURI(a);
    if (local) openedEditors.add(local);
    expect(local?.getSelectedText()).toBe("Alpha");
    expect(source.getActiveItem()).toBe(item);
    expect(source.getPendingItem()).toBeNull();
    expect(remote.getSelectedBufferRange().isEqual(remoteSelection)).toBe(true);
  });

  it("keeps a newer active tab and skips match selection while the result opener resolves", async () => {
    lumine.config.set("search-panel.projectSearchResultsPaneSplitDirection", "none");
    const { pane: item, results } = await selectedMatch();
    const workspace = lumine.workspace;
    const pane = workspace.paneForItem(item);
    const alternative = workspace.buildTextEditor();
    const target = workspace.buildTextEditor({ buffer: await TextBuffer.load(a) });
    const selecting = spyOn(target, "setSelectedBufferRange").and.callThrough();
    openedEditors.add(alternative).add(target);
    pane.addItem(alternative);
    expect(pane.getActiveItem()).toBe(item);
    const entered = deferred();
    const opening = deferred();
    const registration = workspace.addPathOpener({
      id: "search-result-delayed-editor",
      label: "Delayed Text Editor",
      canOpen: (uri) => uri === a,
      open: () => {
        entered.resolve();
        return opening.promise;
      },
    });
    const open = spyOn(workspace, "open").and.callThrough();
    const confirmation = results.confirmResult({ pending: true });
    try {
      await Promise.race([
        entered.promise,
        confirmation.then(() => {
          throw new Error("Confirming the match did not enter the delayed opener.");
        }),
      ]);
      const { activation } = open.calls.mostRecent().args[1];
      expect(activation.isCurrent()).toBe(true);
      pane.activateItem(alternative);
      expect(activation.isCurrent()).toBe(false);
      opening.resolve(target);
      await confirmation;

      expect(workspace.paneForItem(target)).toBeUndefined();
      expect(pane.getActiveItem()).toBe(alternative);
      expect(pane.getPendingItem()).toBeNull();
      expect(selecting).not.toHaveBeenCalled();
    } finally {
      opening.resolve(target);
      await Promise.allSettled([confirmation]);
      registration.dispose();
    }
  });

  it("cancels a held open when its results pane switches models", async () => {
    const { pane: item, results } = await selectedMatch();
    const target = await lumine.workspace.open(a);
    openedEditors.add(target);
    const gate = deferred();
    const open = spyOn(lumine.workspace, "open").and.returnValue(gate.promise);
    const selecting = spyOn(target, "setSelectedBufferRange").and.callThrough();
    const navigating = results.confirmResult();
    try {
      const signal = open.calls.mostRecent()?.args[1]?.signal;
      expect(signal?.aborted).toBe(false);
      await item.setModel(main.createResultsModel(main.findOptions));
      expect(signal?.aborted).toBe(true);
    } finally {
      gate.resolve(target);
      await navigating;
    }

    expect(selecting).not.toHaveBeenCalled();
  });

  it("cancels a held open when its results pane leaves the invoking window", async () => {
    const { pane: item, results } = await selectedMatch();
    const workspace = lumine.workspace;
    const source = workspace.paneForItem(item);
    const target = await workspace.open(a);
    openedEditors.add(target);
    const gate = deferred();
    const realOpen = workspace.open.bind(workspace);
    const open = spyOn(workspace, "open").and.callFake((uri, options) =>
      uri === a ? gate.promise : realOpen(uri, options),
    );
    const selecting = spyOn(target, "setSelectedBufferRange").and.callThrough();
    const navigating = results.confirmResult();
    try {
      const signal = open.calls.mostRecent()?.args[1]?.signal;
      expect(signal?.aborted).toBe(false);
      const auxiliary = await workspace.openEditorWindow({ show: false });
      await workspace.movePaneItem(item, {
        targetPane: auxiliary.getEditorContainer().getActivePane(),
      });
      expect(workspace.paneForItem(item)).not.toBe(source);
      expect(signal?.aborted).toBe(true);
    } finally {
      gate.resolve(target);
      await navigating;
    }

    expect(selecting).not.toHaveBeenCalled();
  });

  it("does not move selection after a retired result's actual open completes", async () => {
    const { pane, results } = await selectedMatch();
    const target = await lumine.workspace.open(a);
    openedEditors.add(target);
    target.setSelectedBufferRange([
      [0, 0],
      [0, 0],
    ]);
    const open = lumine.workspace.open.bind(lumine.workspace);
    const arrived = deferred(),
      gate = deferred();
    pending.push(gate);
    spyOn(lumine.workspace, "open").and.callFake(async (...args) => {
      const item = await open(...args);
      if (args[0] === a) {
        arrived.resolve();
        await gate.promise;
      }
      return item;
    });
    const navigating = results.confirmResult();
    try {
      await arrived.promise;
      await lumine.workspace.paneForItem(pane).destroyItem(pane, true);
      await pane.destruction;
    } finally {
      gate.resolve();
      await navigating;
    }
    expect(target.getSelectedBufferRange().serialize()).toEqual([
      [0, 0],
      [0, 0],
    ]);
    expect(target.isDestroyed()).toBe(false);
  });
});
