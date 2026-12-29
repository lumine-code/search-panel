const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

async function removeTemporaryDirectory(directory) {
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
}

describe("search preference storage", () => {
  let main;

  beforeEach(async () => {
    main = (await lumine.packages.activatePackage("search-panel")).mainModule;
    await Promise.all([
      main.globalState.update("options", undefined),
      main.workspaceState.update("patterns", undefined),
      main.workspaceState.update("findHistory", undefined),
    ]);
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("search-panel");
  });

  it("reads global options and project history only when the search runtime is needed", async () => {
    assert.equal(main.runtime, null);
    await main.globalState.update("options", { useRegex: true });
    await main.workspaceState.update("patterns", { pathsPattern: "src/**" });
    await main.workspaceState.update("findHistory", ["first", "second"]);
    assert.equal(main.runtime, null);

    main.ensureRuntime();

    assert.equal(main.findOptions.useRegex, true);
    assert.equal(main.findOptions.pathsPattern, "src/**");
    assert.equal(main.findHistory.getLast(), "second");
    assert.equal(main.workspaceState.get("options"), undefined);
    assert.equal(main.globalState.get("findHistory"), undefined);
  });

  it("retains searches and option changes across package generations", async () => {
    main.ensureRuntime();
    await main.findHistory.add("needle");
    main.findOptions.set({ caseSensitive: true, pathsPattern: "lib/**" });
    await conditionPromise(
      () =>
        main.globalState.get("options", {}).caseSensitive === true &&
        main.workspaceState.get("patterns", {}).pathsPattern === "lib/**",
    );
    await lumine.packages.deactivatePackage("search-panel");
    main = (await lumine.packages.activatePackage("search-panel")).mainModule;
    main.ensureRuntime();

    assert.equal(main.findHistory.getLast(), "needle");
    assert.equal(main.findOptions.caseSensitive, true);
    assert.equal(main.findOptions.pathsPattern, "lib/**");
  });

  it("applies both initial snapshots in one update before refreshing a window", async (t) => {
    await main.globalState.update("options", { caseSensitive: true });
    await main.workspaceState.update("patterns", { pathsPattern: "src/**" });
    main.ensureRuntime();
    const options = new main.runtime.FindOptions({ caseSensitive: false });
    const set = t.mock.method(options, "set");
    const seen = [];
    const subscription = main.observeOptions(options, () =>
      seen.push([options.caseSensitive, options.pathsPattern]),
    );
    try {
      assert.equal(set.mock.callCount(), 1);
      assert.deepEqual(seen, [[true, "src/**"]]);
    } finally {
      subscription.dispose();
    }
  });

  it("does not reread both stores or replay committed drafts into the originating window", async (t) => {
    main.ensureRuntime();
    const peer = new main.runtime.FindOptions();
    const binding = main.observeOptions(peer);
    try {
      const readGlobal = t.mock.method(main.globalState, "get");
      const readProject = t.mock.method(main.workspaceState, "get");
      const local = t.mock.method(main.findOptions, "set");
      const remote = t.mock.method(peer, "set");
      for (let i = 0; i < 32; i++) main.findOptions.set({ replacePattern: "draft" + i });
      await main.workspaceState.update("flush", true);
      assert.equal(readGlobal.mock.callCount(), 0);
      assert.equal(readProject.mock.callCount(), 0);
      assert.equal(local.mock.callCount(), 32);
      assert.equal(remote.mock.callCount(), 32);
      assert.equal(peer.replacePattern, "draft31");

      main.findOptions.set({ pathsPattern: "src/**" });
      peer.set({ replacePattern: "peer" });
      await main.workspaceState.update("flush", false);
      for (const options of [main.findOptions, peer]) {
        assert.equal(options.pathsPattern, "src/**");
        assert.equal(options.replacePattern, "peer");
      }
    } finally {
      binding.dispose();
    }
  });

  it("releases a no-op edit without an echo and reconciles failed edits against the latest commit", async (t) => {
    main.ensureRuntime();
    const { workspaceState, findOptions } = main;
    await workspaceState.update("patterns", { replacePattern: "original" });
    const first = Promise.withResolvers();
    const noop = Promise.withResolvers();
    const failure = Promise.withResolvers();
    const writes = [first, noop, failure];
    t.mock.method(workspaceState, "mutate", () => writes.shift().promise);
    const report = t.mock.method(lumine.notifications, "addError", () => {});

    findOptions.set({ replacePattern: "draft" });
    findOptions.set({ replacePattern: "original" });
    noop.resolve();
    await globalThis.flushMicrotasks();
    await workspaceState.update("patterns", { replacePattern: "peer" });
    assert.equal(findOptions.replacePattern, "peer");

    findOptions.set({ replacePattern: "pending" });
    first.resolve();
    await globalThis.flushMicrotasks();
    await workspaceState.update("patterns", { replacePattern: "latest", pathsPattern: "lib/**" });
    assert.equal(findOptions.replacePattern, "pending");
    assert.equal(findOptions.pathsPattern, "lib/**");
    failure.reject(new Error("storage failure"));
    await globalThis.flushMicrotasks();
    assert.equal(findOptions.replacePattern, "latest");
    assert.equal(findOptions.pathsPattern, "lib/**");
    globalThis.assertCalledWith(report, "Unable to save search preferences", {
      detail: "storage failure",
    });
  });

  it("updates live models when stored preferences change", async () => {
    main.ensureRuntime();
    const options = main.findOptions;
    const history = main.findHistory;
    await main.globalState.update("options", { wholeWord: true });
    await main.workspaceState.update("findHistory", ["incoming"]);

    assert.equal(main.findOptions, options);
    assert.equal(main.findHistory, history);
    assert.equal(options.wholeWord, true);
    assert.equal(history.getLast(), "incoming");
    await main.workspaceState.update("findHistory", undefined);
    assert.equal(history.length, 0);
  });

  it("preserves history navigation when its own search is committed", async () => {
    main.ensureRuntime();
    await main.findHistory.add("first");
    const buffer = new main.runtime.TextBuffer("second");
    const cycler = new main.runtime.HistoryCycler(buffer, main.findHistory);
    try {
      cycler.store();
      await conditionPromise(() => main.workspaceState.get("findHistory", []).at(-1) === "second");

      cycler.previous();

      assert.equal(buffer.getText(), "first");
    } finally {
      cycler.dispose();
      buffer.destroy();
    }
  });

  it("does not replay older option values over later pending edits", async () => {
    main.ensureRuntime();
    const changes = [];
    const subscription = main.findOptions.onDidChange((change) => changes.push(change));
    try {
      main.findOptions.set({ useRegex: true });
      main.findOptions.set({ wholeWord: true });
      await conditionPromise(() => main.globalState.get("options", {}).wholeWord === true);

      assert.deepEqual(
        changes.filter((change) => change.useRegex === false),
        [],
      );
      assert.deepEqual(
        changes.filter((change) => change.wholeWord === false),
        [],
      );
    } finally {
      subscription.dispose();
    }
  });

  it("updates the existing project fields when stored patterns change", async (t) => {
    main.ensureRuntime();
    main.createProjectFindView();
    const view = main.projectFindView;
    view.findEditor.setText("query being edited");
    view.findEditor.setSelectedBufferRange([
      [0, 2],
      [0, 8],
    ]);
    const selection = view.findEditor.getSelectedBufferRange();
    const mutate = t.mock.method(main.workspaceState, "mutate");
    await main.workspaceState.update("patterns", {
      replacePattern: "restored replacement",
      pathsPattern: "lib/**",
    });

    assert.equal(main.projectFindView, view);
    assert.equal(view.replaceEditor.getText(), "restored replacement");
    assert.equal(view.pathsEditor.getText(), "lib/**");
    assert.equal(view.findEditor.getText(), "query being edited");
    assert.deepEqual(view.findEditor.getSelectedBufferRange(), selection);
    assert.equal(mutate.mock.callCount(), 0);
  });

  it("captures edits from search fields without waiting for a search or debounce", async () => {
    main.ensureRuntime();
    main.createProjectFindView();
    main.projectFindView.replaceEditor.setText("replacement");
    main.projectFindView.pathsEditor.setText("src/**");
    await main.workspaceState.update("findHistory", ["flush pending writes"]);

    assert.deepEqual(main.workspaceState.get("patterns"), {
      replacePattern: "replacement",
      pathsPattern: "src/**",
    });
  });

  it("rebinds fields and history while outgoing project writes are still pending", async () => {
    const originalPaths = lumine.project.getPaths();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "lumine-search-state-"));
    const first = path.join(root, "first");
    const second = path.join(root, "second");
    fs.mkdirSync(first);
    fs.mkdirSync(second);
    try {
      lumine.project.setPaths([first]);
      main.ensureRuntime();
      main.createProjectFindView();
      const view = main.projectFindView;
      view.replaceEditor.setText("first replacement");
      view.pathsEditor.setText("first/**");
      const outgoing = main.findHistory.add("first search");

      lumine.project.setPaths([second]);

      assert.equal(view.replaceEditor.getText(), "");
      assert.equal(view.pathsEditor.getText(), "");
      assert.deepEqual(main.findHistory.items, []);
      view.replaceEditor.setText("second replacement");
      view.pathsEditor.setText("second/**");
      const incoming = main.findHistory.add("second search");
      await outgoing;
      await incoming;
      await main.workspaceState.update("flush", true);

      assert.equal(view.replaceEditor.getText(), "second replacement");
      assert.equal(view.pathsEditor.getText(), "second/**");
      assert.deepEqual(main.findHistory.items, ["second search"]);
      lumine.project.setPaths([first]);
      assert.equal(view.replaceEditor.getText(), "first replacement");
      assert.equal(view.pathsEditor.getText(), "first/**");
      assert.deepEqual(main.findHistory.items, ["first search"]);
    } finally {
      lumine.project.setPaths(originalPaths);
      await lumine.fileWatchClient.settlePendingTeardown();
      await removeTemporaryDirectory(root);
    }
  });

  it("keeps the final toggle and history selection through several queued writes", async () => {
    main.ensureRuntime();
    const buffer = new main.runtime.TextBuffer("first");
    const cycler = new main.runtime.HistoryCycler(buffer, main.findHistory);
    const changes = [];
    const subscription = main.findOptions.onDidChange((change) => changes.push(change));
    try {
      cycler.store();
      buffer.setText("second");
      cycler.store();
      main.findOptions.set({ useRegex: true });
      main.findOptions.set({ useRegex: false });
      await main.workspaceState.update("flush", true);

      cycler.previous();
      assert.equal(buffer.getText(), "first");
      assert.deepEqual(changes, [{ useRegex: true }, { useRegex: false }]);
    } finally {
      subscription.dispose();
      cycler.dispose();
      buffer.destroy();
    }
  });

  it("refreshes existing buffer matches when another window changes a search option", async () => {
    await lumine.packages.activatePackage("language-regex");
    const editor = await lumine.workspace.open();
    editor.setText("oneX two");
    main.ensureRuntime();
    main.createFindView();
    main.findView.findEditor.setText("one.");
    main.findView.search();
    assert.equal(main.activeTarget.getResultCount(), 0);

    await main.globalState.update("options", { useRegex: true });

    assert.equal(main.findOptions.useRegex, true);
    assert.equal(main.activeTarget.getResultCount(), 1);
  });

  it("cancels the outgoing project scan and ignores its late results", async (t) => {
    main.ensureRuntime();
    const originalPaths = lumine.project.getPaths();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "lumine-search-scan-"));
    let report;
    let finish;
    const scan = new Promise((resolve) => (finish = resolve));
    scan.cancel = t.mock.fn();
    const scans = t.mock.method(lumine.workspace, "scan", (_regex, _options, callback) => {
      report = callback;
      return scan;
    });
    try {
      const search = main.resultsModel.search("needle", "", "");
      lumine.project.setPaths([root]);
      report({
        filePath: path.join(root, "outgoing-result.txt"),
        matches: [
          {
            matchText: "needle",
            lineText: "needle",
            range: [
              [0, 0],
              [0, 6],
            ],
          },
        ],
      });
      finish();
      await search;

      assert.ok(scan.cancel.mock.callCount() > 0);
      assert.equal(main.resultsModel.getPathCount(), 0);
      await main.resultsModel.search("needle", "", "", { onlyRunIfChanged: true });
      assert.equal(scans.mock.callCount(), 2);
    } finally {
      finish();
      lumine.project.setPaths(originalPaths);
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("does not start a search in the next project when an outgoing replacement finishes", async (t) => {
    main.ensureRuntime();
    const originalPaths = lumine.project.getPaths();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "lumine-search-replace-"));
    const scan = Object.assign(Promise.resolve(), { cancel() {} });
    const scanResult = scan;
    const scans = t.mock.method(lumine.workspace, "scan", () => scanResult);
    let report;
    let finish;
    const replacement = new Promise((resolve) => (finish = resolve));
    t.mock.method(lumine.workspace, "replaceSearchResults", (_text, _results, callback) => {
      report = callback;
      return replacement;
    });
    try {
      await main.resultsModel.search("needle", "", "replacement");
      const operation = main.resultsModel.replace("replacement", []);
      lumine.project.setPaths([root]);
      report({ replacements: 2 });
      finish();
      await operation;

      assert.equal(scans.mock.callCount(), 1);
      assert.equal(main.resultsModel.replacementCount, null);
    } finally {
      finish();
      lumine.project.setPaths(originalPaths);
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
