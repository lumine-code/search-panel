const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

describe("Search project transitions", () => {
  let root, projectA, projectB, main, release;
  beforeEach(async () => {
    root = fs.realpathSync.native(
      fs.mkdtempSync(path.join(os.tmpdir(), "lumine-search-transition-")),
    );
    projectA = path.join(root, "a");
    projectB = path.join(root, "b");
    fs.mkdirSync(projectA);
    fs.mkdirSync(projectB);
    fs.writeFileSync(path.join(projectA, "source.txt"), "needle A\n");
    globalThis.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage("search-panel")).mainModule;
    lumine.project.setPaths([projectB]);
    await main.workspaceState.update("patterns", {
      pathsPattern: "b/**",
      replacePattern: "replacement B",
    });
    lumine.project.setPaths([projectA]);
    await main.workspaceState.update("patterns", {
      pathsPattern: "a/**",
      replacePattern: "replacement A",
    });
    await lumine.workspace.open(path.join(projectA, "source.txt"));
    main.createProjectFindView();
    main.projectFindView.findEditor.setText("needle A");
    await main.workspaceState.mutate("patterns", (value) => value);
  });
  afterEach(async () => {
    release?.();
    await lumine.packages.deactivatePackage("search-panel");
    lumine.project.setPaths([]);
    for (const editor of lumine.workspace.getTextEditors()) editor.destroy();
    await lumine.fileWatchClient.settlePendingTeardown();
    const temporaryRoot = fs.realpathSync.native(os.tmpdir());
    if (
      path.dirname(fs.realpathSync.native(root)) !== temporaryRoot ||
      !path.basename(root).startsWith("lumine-search-transition-")
    )
      throw new Error("Search transition scratch escaped its temporary root");
    await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    release = null;
  });
  it("applies incoming patterns before paths change without starting a project scan", async (t) => {
    const scanResult = Object.assign(Promise.resolve(), { cancel() {} });
    const scans = t.mock.method(lumine.workspace, "scan", () => scanResult);
    let observedRoots;
    const subscription = main.workspaceState.observe("patterns", (_state, { scopeChanged }) => {
      if (scopeChanged) observedRoots = lumine.project.getPaths();
    });
    try {
      assert.equal(await lumine.project.setState([projectB]), true);
      assert.deepEqual(observedRoots, [projectA]);
      assert.equal(main.projectFindView.pathsEditor.getText(), "b/**");
      assert.equal(main.projectFindView.replaceEditor.getText(), "replacement B");
      assert.equal(scans.mock.callCount(), 0);
    } finally {
      subscription.dispose();
    }
  });
  it("does not launch an outgoing search after its result pane finishes opening in the next project", async (t) => {
    const view = main.projectFindView;
    const opened = new Promise((resolve) => (release = resolve));
    const showResultPaneResult = opened;
    t.mock.method(view, "showResultPane", () => showResultPaneResult);
    const scanResult2 = Object.assign(Promise.resolve(), { cancel() {} });
    const scans = t.mock.method(lumine.workspace, "scan", () => scanResult2);
    const searching = view.search();
    assert.equal(await lumine.project.setState([projectB]), true);
    assert.equal(main.workspaceState.get("patterns").pathsPattern, "b/**");
    release();
    await searching;
    await main.workspaceState.mutate("patterns", (value) => value);
    assert.equal(scans.mock.callCount(), 0);
    assert.equal(main.workspaceState.get("patterns").pathsPattern, "b/**");
    assert.equal(main.workspaceState.get("patterns").replacePattern, "replacement B");
  });

  it("retires an outgoing search as soon as storage changes, before project paths are restored", async (t) => {
    const view = main.projectFindView;
    const opened = new Promise((resolve) => (release = resolve));
    const showResultPaneResult2 = opened;
    t.mock.method(view, "showResultPane", () => showResultPaneResult2);
    const scanResult3 = Object.assign(Promise.resolve(), { cancel() {} });
    const scans = t.mock.method(lumine.workspace, "scan", () => scanResult3);
    const storage = lumine.packages.storage;
    const switchProject = storage.switchProject.bind(storage);
    let releaseSwitch;
    let didRebind;
    const rebound = new Promise((resolve) => (didRebind = resolve));
    const resumeSwitch = new Promise((resolve) => (releaseSwitch = resolve));
    t.mock.method(storage, "switchProject", (paths) => {
      const switching = switchProject(paths);
      if (paths[0] !== projectB) return switching;
      didRebind();
      return switching.then(() => resumeSwitch);
    });
    const searching = view.search();
    const changing = lumine.project.setState([projectB]);
    await rebound;
    try {
      assert.deepEqual(lumine.project.getPaths(), [projectA]);
      release();
      await searching;
      await main.workspaceState.mutate("patterns", (value) => value);
      assert.equal(scans.mock.callCount(), 0);
      assert.equal(main.workspaceState.get("patterns").pathsPattern, "b/**");
    } finally {
      release();
      releaseSwitch();
      await changing;
      await searching;
    }
  });

  it("starts only the latest search when two result-pane openings overlap", async (t) => {
    const view = main.projectFindView;
    let releaseFirst;
    const firstPane = new Promise((resolve) => (releaseFirst = resolve));
    const lastPane = new Promise((resolve) => (release = resolve));
    t.mock.method(
      view,
      "showResultPane",
      (
        (values) => () =>
          values.shift()
      )([firstPane, lastPane]),
    );
    const scanResult4 = Object.assign(Promise.resolve(), { cancel() {} });
    const scans = t.mock.method(lumine.workspace, "scan", () => scanResult4);
    const first = view.search();
    view.findEditor.setText("latest needle");
    const last = view.search();
    try {
      releaseFirst();
      await first;
      assert.equal(scans.mock.callCount(), 0);
      release();
      await last;
      assert.equal(scans.mock.callCount(), 1);
      assert.equal(scans.mock.calls.at(-1).arguments[0].source, "latest needle");
    } finally {
      releaseFirst();
      release();
      await Promise.all([first, last]);
    }
  });
});
