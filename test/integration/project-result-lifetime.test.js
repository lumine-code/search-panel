const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { TextBuffer } = require("lumine");

describe("Project search result publication boundaries", () => {
  let main, view, directory, originalPaths, a, b, pending, openedEditors;
  beforeEach(async (t) => {
    for (const name of ["openPath", "openExternal", "openApplication", "showItemInFolder"])
      t.mock.method(lumine.shell, name, async () => {});
    t.mock.method(lumine.application, "openWindow", async () => {});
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
    globalThis.attachToDOM(lumine.views.getView(lumine.workspace));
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
  it("keeps the newer real scan when queued callbacks and completion from the old scan arrive", async (t) => {
    const scan = lumine.workspace.scan.bind(lumine.workspace);
    const calls = [];
    t.mock.method(lumine.workspace, "scan", (regex, options, callback) => {
      const completed = Promise.withResolvers(),
        gate = Promise.withResolvers(),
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
    assert.deepEqual(view.model.getPaths(), []);
    assert.equal(view.model.inProgressSearchPromise, calls[1].promise);
    calls[1].gate.resolve();
    await second;
    assert.deepEqual(view.model.getPaths(), [b]);
  });

  it("reruns the latest confirmation when case sensitivity changes while the results pane opens", async (t) => {
    view.findEditor.setText("alpha");
    view.pathsEditor.setText("a.txt");
    view.model.getFindOptions().set({ caseSensitive: false });
    await view.confirm();
    assert.equal(view.model.getMatchCount(), 1);

    const opening = Promise.withResolvers();
    pending.push(opening);
    const showResultPaneResult = opening.promise;
    const show = t.mock.method(view, "showResultPane", () => showResultPaneResult);
    const scan = t.mock.method(lumine.workspace, "scan");
    view.toggleCaseOption();
    const confirm = view.confirm();
    assert.equal(show.mock.callCount(), 2);
    opening.resolve();
    await confirm;

    assert.equal(view.model.getFindOptions().caseSensitive, true);
    assert.equal(scan.mock.callCount(), 1);
    assert.equal(view.model.getMatchCount(), 0);

    await view.confirm();
    assert.equal(scan.mock.callCount(), 1);
  });

  it("uses the current row count to append expanded and collapsed file results in stream order", async (t) => {
    fs.writeFileSync(b, "Alpha\n");
    view.findEditor.setText("Alpha");
    const pane = await view.showResultPane();
    const results = pane.refs.resultsView;
    pane.collapseAllResults();
    const countEarlierRows = t.mock.method(results, "getRowCountBefore");
    const subscription = view.model.onDidAddResult(() => {
      if (view.model.getPathCount() === 1) results.expandResult();
    });

    try {
      await view.confirm();

      const [first, second] = view.model.getPaths();
      assert.deepEqual([first, second].sort(), [a, b]);
      assert.deepEqual(results.rowGroupLengths, [2, 1]);
      assert.deepEqual(
        results.resultRows.map((row) => row.group.result.filePath),
        [first, first, second],
      );
      assert.deepEqual(globalThis.callArgs(countEarlierRows), [[0]]);
    } finally {
      subscription.dispose();
    }
  });

  it("keeps project-field subscriptions alive after preserving an actual results tab", async (t) => {
    view.findEditor.setText("Alpha");
    view.pathsEditor.setText("a.txt");
    await view.search({});
    const pane = await view.showResultPane();
    await pane.dontOverrideTab();
    const publish = t.mock.method(view, "generateResultsMessage");
    view.findEditor.setText("Beta");
    view.pathsEditor.setText("b.txt");
    await view.search({});
    assert.ok(publish.mock.callCount() > 0);
    assert.deepEqual(pane.model.getPaths(), [a]);
    assert.deepEqual(view.model.getPaths(), [b]);
    const options = view.model.getFindOptions();
    const update = t.mock.method(view, "updateOptionViews");
    await view.destroy();
    options.set({ caseSensitive: !options.caseSensitive });
    assert.equal(update.mock.callCount(), 0);
  });
  it("disconnects both native result observers when the pane closes", async (t) => {
    const item = await view.showResultPane();
    const pane = lumine.workspace.paneForItem(item);
    // The window can also create scrollbars for panels that stay open.
    // Track the two observers owned by this item before it leaves the pane.
    const results = item.refs.resultsView;
    const observers = [results.resizeObserver, results.refs.listView.resizeObserver];
    assert.notEqual(observers[0], observers[1]);
    const releases = observers.map((observer) => {
      assert.ok(observer instanceof window.ResizeObserver);
      return t.mock.method(observer, "disconnect");
    });
    await pane.destroyItem(item, true);
    await item.destruction;
    for (const release of releases) assert.equal(release.mock.callCount(), 1);
  });
  it("reports invalid expressions in literal notification details and resets the panel", async (t) => {
    const notify = t.mock.method(lumine.notifications, "addError", () => {});
    view.model.getFindOptions().set({ useRegex: true });
    view.findEditor.setText("<b>x</b>[");
    await view.search({});
    assert.equal(notify.mock.callCount(), 1);
    const [title, options] = notify.mock.calls[0].arguments;
    assert.equal(title, "Project search failed");
    assert.ok(options.detail.includes("<b>x</b>"));
    assert.equal(view.refs.descriptionLabel.textContent, "Find in Project");
  });

  it("reports skipped paths once, keeps matches and retries before allowing Replace All", async (t) => {
    const notify = t.mock.method(lumine.notifications, "addError", () => {});
    const confirm = t.mock.method(lumine.window, "confirm", async () => 1);
    const scan = lumine.workspace.scan.bind(lumine.workspace);
    const partial = t.mock.method(lumine.workspace, "scan", (regex, options, collect) => {
      collect(null, new Error("broken [first].link"));
      collect(null, new Error("broken <second>.link"));
      return scan(regex, options, collect);
    });
    view.findEditor.setText("Alpha");
    const pane = await view.showResultPane();
    await view.confirm();
    await lumine.views.getNextUpdatePromise();
    assert.deepEqual(view.model.getPaths(), [a]);
    assert.equal(notify.mock.callCount(), 1);
    const [title, options] = notify.mock.calls[0].arguments;
    assert.equal(title, "Project search is incomplete");
    assert.ok(options.detail.includes("broken [first].link"));
    assert.ok(options.detail.includes("broken <second>.link"));
    assert.doesNotMatch(pane.element.textContent, /broken/);
    assert.doesNotMatch(view.refs.descriptionLabel.textContent, /broken/);
    assert.match(pane.refs.previewCount.textContent, /1 result.*incomplete/i);
    assert.equal(view.canReplaceResults, false);
    await view.replaceAll();
    assert.equal(confirm.mock.callCount(), 0);

    partial.mock.restore();
    await view.confirm();
    await lumine.views.getNextUpdatePromise();
    assert.equal(view.model.searchErrors, null);
    assert.doesNotMatch(pane.refs.previewCount.textContent, /incomplete/i);
    assert.equal(view.canReplaceResults, true);
    assert.equal(notify.mock.callCount(), 1);
  });

  it("distinguishes an incomplete search without matches from a successful empty search", async (t) => {
    const notify = t.mock.method(lumine.notifications, "addError", () => {});
    t.mock.method(lumine.workspace, "scan", (_regex, _options, collect) => {
      collect(null, new Error("unreadable"));
      return Promise.resolve();
    });
    view.findEditor.setText("missing");
    const pane = await view.showResultPane();
    await view.confirm();
    await lumine.views.getNextUpdatePromise();
    assert.equal(notify.mock.callCount(), 1);
    assert.equal(pane.element.classList.contains("no-results"), false);
    assert.match(pane.refs.previewCount.textContent, /incomplete/i);
    assert.match(view.refs.descriptionLabel.textContent, /incomplete/i);
  });

  it("reports a rejected scan once without leaving a searching label", async (t) => {
    const notify = t.mock.method(lumine.notifications, "addError", () => {});
    t.mock.method(lumine.workspace, "scan", async () => {
      throw new Error("invalid glob");
    });
    view.findEditor.setText("Alpha");
    await view.confirm();
    assert.equal(notify.mock.callCount(), 1);
    assert.equal(notify.mock.calls[0].arguments[1].detail, "invalid glob");
    assert.equal(view.refs.descriptionLabel.textContent, "Find in Project");
  });
  async function selectedMatch() {
    fs.writeFileSync(a, "first\nsecond\nAlpha\nlast\n");
    view.findEditor.setText("Alpha");
    view.pathsEditor.setText("a.txt");
    await view.search({});
    const pane = await view.showResultPane();
    const results = pane.refs.resultsView;
    results.selectedRowIndex = results.resultRows.findIndex((row) => row.data.matches?.length);
    assert.ok(results.selectedRowIndex > -1);
    return { pane, results };
  }
  for (const method of ["confirmResult", "openInNewTab"]) {
    it(`opens the precise source match through ${method} without replacing a custom viewer`, async (t) => {
      const { pane: item, results } = await selectedMatch();
      const workspace = lumine.workspace;
      const source = workspace.paneForItem(item);
      const sibling = source.splitRight({ activate: false });
      const viewer = {
        element: document.createElement("div"),
        getPath: () => a,
        getURI: () => a,
        getTitle: () => "Grid view",
        setSelectedBufferRange: t.mock.fn(),
      };
      const registration = workspace.addPathOpener({
        id: "search-result-grid",
        label: "Grid view",
        canOpen: (uri) => uri === a,
        open: () => viewer,
        handlesItem: (candidate) => candidate === viewer,
      });
      try {
        assert.equal(await workspace.open(a, { pane: sibling }), viewer);
        const draft = document.createElement("input");
        draft.value = "unsaved grid draft";
        viewer.element.append(draft);
        source.activate();
        await results[method]();
        const [editor] = workspace.getTextEditorsForPath(a, { exact: true });
        assert.ok(editor);
        openedEditors.add(editor);
        assert.equal(editor.getSelectedText(), "Alpha");
        assert.equal(workspace.paneForItem(viewer), sibling);
        assert.equal(sibling.getActiveItem(), viewer);
        assert.equal(draft.value, "unsaved grid draft");
        assert.equal(viewer.setSelectedBufferRange.mock.callCount(), 0);
        await results.selectRow(0);
        const opened = t.mock.method(workspace, "open");
        await results.openInNewTab();
        assert.equal(opened.mock.calls[0].arguments[1].opener, undefined);
      } finally {
        registration.dispose();
        if (workspace.paneForItem(viewer)) await sibling.destroyItem(viewer, true);
      }
    });

    it(`reveals the actual match row through ${method}`, async (t) => {
      const { results } = await selectedMatch();
      const editor = await lumine.workspace.open(a);
      openedEditors.add(editor);
      editor.foldBufferRange([
        [0, 0],
        [3, 0],
      ]);
      const unfold = t.mock.method(editor, "unfoldBufferRow");
      await results[method]();
      globalThis.assertCalledWith(unfold, 2);
      assert.equal(editor.getSelectedText(), "Alpha");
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
      assert.equal(destination?.getContainer().getWindow(), auxiliary);
      assert.equal(editor?.getSelectedText(), "Alpha");
    });
  }

  it("stops a reveal when unfolding the match replaces the active results", async (t) => {
    const { results } = await selectedMatch();
    const editor = await lumine.workspace.open(a, { opener: "text-editor" });
    openedEditors.add(editor);
    t.mock.method(editor, "unfoldBufferRow", () => results.cancelNavigation());
    const select = t.mock.method(editor, "setSelectedBufferRange");
    const scroll = t.mock.method(editor, "scrollToZone");
    await results.confirmResult();
    assert.equal(select.mock.callCount(), 0);
    assert.equal(scroll.mock.callCount(), 0);
  });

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
    assert.equal(auxiliary.getEditorContainer().getPanes().length, 2);
    assert.equal(editor?.getSelectedText(), "Alpha");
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
      assert.notEqual(local, remote);
      const remoteSelection = remote.getSelectedBufferRange();
      lumine.config.set("search-panel.projectSearchResultsPaneSplitDirection", "right");
      mainPane.activate();

      if (method === "confirmResult") await results.confirmResult({ pending: true });
      else await results.openInNewTab();

      assert.equal(auxiliary.getEditorContainer().getActivePane(), sibling);
      assert.equal(sibling.getActiveItem(), local);
      assert.equal(auxiliary.getEditorContainer().getPanes().length, 2);
      assert.equal(local.getSelectedText(), "Alpha");
      assert.equal(sibling.getPendingItem(), null);
      assert.equal(remote.getSelectedBufferRange().isEqual(remoteSelection), true);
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
    assert.equal(local?.getSelectedText(), "Alpha");
    assert.equal(source.getActiveItem(), item);
    assert.equal(source.getPendingItem(), null);
    assert.equal(remote.getSelectedBufferRange().isEqual(remoteSelection), true);
  });

  it("keeps a newer active tab and skips match selection while the result opener resolves", async (t) => {
    lumine.config.set("search-panel.projectSearchResultsPaneSplitDirection", "none");
    const { pane: item, results } = await selectedMatch();
    const workspace = lumine.workspace;
    const pane = workspace.paneForItem(item);
    const alternative = workspace.buildTextEditor();
    const target = workspace.buildTextEditor({ buffer: await TextBuffer.load(a) });
    const selecting = t.mock.method(target, "setSelectedBufferRange");
    openedEditors.add(alternative).add(target);
    pane.addItem(alternative);
    assert.equal(pane.getActiveItem(), item);
    const entered = Promise.withResolvers();
    const opening = Promise.withResolvers();
    const registration = t.mock.method(workspace, "openTextFile", (uri) => {
      assert.equal(uri, a);
      entered.resolve();
      return opening.promise;
    });
    const open = t.mock.method(workspace, "open");
    const confirmation = results.confirmResult({ pending: true });
    try {
      await Promise.race([
        entered.promise,
        confirmation.then(() => {
          throw new Error("Confirming the match did not enter the delayed opener.");
        }),
      ]);
      const { activation } = open.mock.calls.at(-1).arguments[1];
      assert.equal(activation.isCurrent(), true);
      pane.activateItem(alternative);
      assert.equal(activation.isCurrent(), false);
      opening.resolve(target);
      await confirmation;

      assert.equal(workspace.paneForItem(target), undefined);
      assert.equal(pane.getActiveItem(), alternative);
      assert.equal(pane.getPendingItem(), null);
      assert.equal(selecting.mock.callCount(), 0);
    } finally {
      opening.resolve(target);
      await Promise.allSettled([confirmation]);
      registration.mock.restore();
    }
  });

  it("cancels a held open when its results pane switches models", async (t) => {
    const { pane: item, results } = await selectedMatch();
    const target = await lumine.workspace.open(a);
    openedEditors.add(target);
    const gate = Promise.withResolvers();
    const openResult = gate.promise;
    const open = t.mock.method(lumine.workspace, "open", () => openResult);
    const selecting = t.mock.method(target, "setSelectedBufferRange");
    const navigating = results.confirmResult();
    try {
      const signal = open.mock.calls.at(-1)?.arguments[1]?.signal;
      assert.equal(signal?.aborted, false);
      await item.setModel(main.createResultsModel(main.findOptions));
      assert.equal(signal?.aborted, true);
    } finally {
      gate.resolve(target);
      await navigating;
    }

    assert.equal(selecting.mock.callCount(), 0);
  });

  it("cancels a held open when its results pane leaves the invoking window", async (t) => {
    const { pane: item, results } = await selectedMatch();
    const workspace = lumine.workspace;
    const source = workspace.paneForItem(item);
    const target = await workspace.open(a);
    openedEditors.add(target);
    const gate = Promise.withResolvers();
    const realOpen = workspace.open.bind(workspace);
    const open = t.mock.method(workspace, "open", (uri, options) =>
      uri === a ? gate.promise : realOpen(uri, options),
    );
    const selecting = t.mock.method(target, "setSelectedBufferRange");
    const navigating = results.confirmResult();
    try {
      const signal = open.mock.calls.at(-1)?.arguments[1]?.signal;
      assert.equal(signal?.aborted, false);
      const auxiliary = await workspace.openEditorWindow({ show: false });
      await workspace.movePaneItem(item, {
        targetPane: auxiliary.getEditorContainer().getActivePane(),
      });
      assert.notEqual(workspace.paneForItem(item), source);
      assert.equal(signal?.aborted, true);
    } finally {
      gate.resolve(target);
      await navigating;
    }

    assert.equal(selecting.mock.callCount(), 0);
  });

  it("does not move selection after a retired result's actual open completes", async (t) => {
    const { pane, results } = await selectedMatch();
    const target = await lumine.workspace.open(a);
    openedEditors.add(target);
    target.setSelectedBufferRange([
      [0, 0],
      [0, 0],
    ]);
    const open = lumine.workspace.open.bind(lumine.workspace);
    const arrived = Promise.withResolvers(),
      gate = Promise.withResolvers();
    pending.push(gate);
    t.mock.method(lumine.workspace, "open", async (...args) => {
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
    assert.deepEqual(target.getSelectedBufferRange().serialize(), [
      [0, 0],
      [0, 0],
    ]);
    assert.equal(target.isDestroyed(), false);
  });
});
