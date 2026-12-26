const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Project search singleton results", () => {
  let main, ResultsPane;
  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage("search-panel")).mainModule;
    main.ensureRuntime();
    main.createProjectFindView();
    ResultsPane = require("../../lib/results-pane");
    main.findOptions.set({ findPattern: "needle" });
  });
  afterEach(async () => {
    await lumine.packages.deactivatePackage("search-panel");
  });

  it("silently skips copying its current result set without changing preview or panes", async (t) => {
    const source = await main.projectFindView.showResultPane();
    const pane = lumine.workspace.paneForItem(source);
    pane.setPendingItem(source);
    const panes = lumine.workspace.getPanes();
    const warnings = t.mock.method(lumine.notifications, "addWarning", () => {});
    const errors = t.mock.method(lumine.notifications, "addError", () => {});
    assert.equal(await lumine.workspace.copyPaneItem(source, { splitDirection: "right" }), null);
    assert.deepEqual(lumine.workspace.getPanes(), panes);
    assert.equal(pane.getPendingItem(), source);
    assert.equal(warnings.mock.callCount(), 0);
    assert.equal(errors.mock.callCount(), 0);
  });

  it("keeps saved result sets unique even when their find patterns match", async () => {
    const first = await main.projectFindView.showResultPane();
    first.model.lastFindPattern = "needle";
    const firstModel = first.model;
    await first.dontOverrideTab();
    const second = await main.projectFindView.showResultPane();
    second.model.lastFindPattern = "needle";
    await second.dontOverrideTab();
    assert.notEqual(first.getSingletonKey(), second.getSingletonKey());
    assert.equal(first.model, firstModel);
    assert.notEqual(second.model, firstModel);
    assert.ok(lumine.workspace.getPaneItems().includes(first));
    assert.ok(lumine.workspace.getPaneItems().includes(second));
    assert.equal(firstModel.destroyed, false);
  });

  it("unpins into the already existing current results without duplicating that resource", async () => {
    const saved = await main.projectFindView.showResultPane();
    await saved.dontOverrideTab();
    const current = await main.projectFindView.showResultPane();
    assert.equal(current.getURI(), ResultsPane.URI);
    assert.equal(await saved.dontOverrideTab(), current);
    assert.equal(saved.isDestroyed(), true);
    assert.deepEqual(lumine.workspace.getPaneItemsForURI(ResultsPane.URI), [current]);
  });

  it("publishes each new URI with the current model and singleton owner already visible", async (t) => {
    const workspace = lumine.workspace;
    const item = await main.projectFindView.showResultPane();
    const savedModel = item.model;
    const observed = [];
    item.onDidChangeURI(({ oldURI, newURI }) => {
      observed.push([oldURI, newURI]);
      assert.equal(workspace.getPaneItemForURI(oldURI), undefined);
      assert.equal(workspace.getPaneItemForURI(newURI), item);
      assert.equal(workspace.getPaneItemForSingletonKey(newURI), item);
      assert.equal(main.resultsModel, main.projectFindView.model);
      assert.equal(item.model === main.resultsModel, newURI === ResultsPane.URI);
    });
    const scan = t.mock.method(workspace, "getPaneItems");
    await item.dontOverrideTab();
    const pinnedURI = item.getURI();
    assert.equal(savedModel.destroyed, false);
    assert.notEqual(main.resultsModel, savedModel);
    await item.dontOverrideTab();
    assert.deepEqual(observed, [
      [ResultsPane.URI, pinnedURI],
      [pinnedURI, ResultsPane.URI],
    ]);
    assert.equal(savedModel.destroyed, true);
    assert.equal(scan.mock.callCount(), 0);
  });

  for (const reason of ["veto", "pinning the replacement"]) {
    it(`keeps saved results after ${reason} during an unpin`, async (t) => {
      const workspace = lumine.workspace;
      const saved = await main.projectFindView.showResultPane();
      await saved.dontOverrideTab();
      const savedURI = saved.getURI();
      const current = await main.projectFindView.showResultPane();
      const listener = workspace.onWillDestroyPaneItem(async ({ item, prevent }) => {
        if (item !== saved) return;
        await Promise.resolve();
        if (reason === "veto") prevent();
        else await current.dontOverrideTab();
      });
      try {
        const open = t.mock.method(workspace, "open");
        await saved.dontOverrideTab();
        assert.equal(open.mock.callCount(), 0);
        assert.equal(workspace.getPaneItemForURI(savedURI), saved);
        assert.equal(saved.model.destroyed, false);
        assert.equal(workspace.getPaneItemForURI(current.getURI()), current);
      } finally {
        listener.dispose();
      }
    });
  }

  it("retires pinned and shared tabs before a new package generation opens the base URI", async () => {
    const workspace = lumine.workspace;
    const saved = await main.projectFindView.showResultPane();
    await saved.dontOverrideTab();
    const current = await main.projectFindView.showResultPane();
    const baseURI = ResultsPane.URI;
    await lumine.packages.unloadPackage("search-panel", { serialize: false });
    for (const item of [saved, current]) {
      assert.equal(item.isDestroyed(), true);
      assert.equal(item.model.destroyed, true);
      assert.equal(workspace.getPaneItemForURI(item.getURI()), undefined);
    }
    const active = (await lumine.packages.activatePackage("search-panel")).mainModule;
    const fresh = await workspace.open(baseURI);
    assert.equal(fresh.model, active.projectFindView.model);
    assert.equal(fresh.model.destroyed, false);
    assert.equal(workspace.getPaneItemForURI(baseURI), fresh);
  });
});
