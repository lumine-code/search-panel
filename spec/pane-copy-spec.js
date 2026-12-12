describe("Project search singleton results", () => {
  let main, ResultsPane;
  beforeEach(async () => {
    jasmine.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage("search-panel")).mainModule;
    main.ensureRuntime();
    main.createProjectFindView();
    ResultsPane = require("../lib/results-pane");
    main.findOptions.set({ findPattern: "needle" });
  });
  afterEach(async () => {
    await lumine.packages.deactivatePackage("search-panel");
  });

  it("silently skips copying its current result set without changing preview or panes", async () => {
    const source = await main.projectFindView.showResultPane();
    const pane = lumine.workspace.paneForItem(source);
    pane.setPendingItem(source);
    const panes = lumine.workspace.getPanes();
    const warnings = spyOn(lumine.notifications, "addWarning");
    const errors = spyOn(lumine.notifications, "addError");
    expect(await lumine.workspace.copyPaneItem(source, { splitDirection: "right" })).toBeNull();
    expect(lumine.workspace.getPanes()).toEqual(panes);
    expect(pane.getPendingItem()).toBe(source);
    expect(warnings).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
  });

  it("keeps saved result sets unique even when their find patterns match", async () => {
    const first = await main.projectFindView.showResultPane();
    first.model.lastFindPattern = "needle";
    const firstModel = first.model;
    await first.dontOverrideTab();
    const second = await main.projectFindView.showResultPane();
    second.model.lastFindPattern = "needle";
    await second.dontOverrideTab();
    expect(first.getSingletonKey()).not.toBe(second.getSingletonKey());
    expect(first.model).toBe(firstModel);
    expect(second.model).not.toBe(firstModel);
    expect(lumine.workspace.getPaneItems()).toContain(first);
    expect(lumine.workspace.getPaneItems()).toContain(second);
    expect(firstModel.destroyed).toBe(false);
  });

  it("unpins into the already existing current results without duplicating that resource", async () => {
    const saved = await main.projectFindView.showResultPane();
    await saved.dontOverrideTab();
    const current = await main.projectFindView.showResultPane();
    expect(current.getURI()).toBe(ResultsPane.URI);
    expect(await saved.dontOverrideTab()).toBe(current);
    expect(saved.isDestroyed()).toBe(true);
    expect(lumine.workspace.getPaneItemsForURI(ResultsPane.URI)).toEqual([current]);
  });

  it("publishes each new URI with the current model and singleton owner already visible", async () => {
    const workspace = lumine.workspace;
    const item = await main.projectFindView.showResultPane();
    const savedModel = item.model;
    const observed = [];
    item.onDidChangeURI(({ oldURI, newURI }) => {
      observed.push([oldURI, newURI]);
      expect(workspace.getPaneItemForURI(oldURI)).toBeUndefined();
      expect(workspace.getPaneItemForURI(newURI)).toBe(item);
      expect(workspace.getPaneItemForSingletonKey(newURI)).toBe(item);
      expect(main.resultsModel).toBe(main.projectFindView.model);
      expect(item.model === main.resultsModel).toBe(newURI === ResultsPane.URI);
    });
    const scan = spyOn(workspace, "getPaneItems").and.callThrough();
    await item.dontOverrideTab();
    const pinnedURI = item.getURI();
    expect(savedModel.destroyed).toBeFalse();
    expect(main.resultsModel).not.toBe(savedModel);
    await item.dontOverrideTab();
    expect(observed).toEqual([
      [ResultsPane.URI, pinnedURI],
      [pinnedURI, ResultsPane.URI],
    ]);
    expect(savedModel.destroyed).toBeTrue();
    expect(scan).not.toHaveBeenCalled();
  });

  for (const reason of ["veto", "pinning the replacement"]) {
    it(`keeps saved results after ${reason} during an unpin`, async () => {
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
        const open = spyOn(workspace, "open").and.callThrough();
        await saved.dontOverrideTab();
        expect(open).not.toHaveBeenCalled();
        expect(workspace.getPaneItemForURI(savedURI)).toBe(saved);
        expect(saved.model.destroyed).toBeFalse();
        expect(workspace.getPaneItemForURI(current.getURI())).toBe(current);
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
      expect(item.isDestroyed()).toBeTrue();
      expect(item.model.destroyed).toBeTrue();
      expect(workspace.getPaneItemForURI(item.getURI())).toBeUndefined();
    }
    const active = (await lumine.packages.activatePackage("search-panel")).mainModule;
    const fresh = await workspace.open(baseURI);
    expect(fresh.model).toBe(active.projectFindView.model);
    expect(fresh.model.destroyed).toBeFalse();
    expect(workspace.getPaneItemForURI(baseURI)).toBe(fresh);
  });
});
