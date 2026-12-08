const FindOptions = require("../lib/find-options");
const ProjectFindView = require("../lib/project-find-view");

describe("project find options", () => {
  it("applies Whole Word to an entire regular-expression alternative", () => {
    const options = new FindOptions();
    options.set({
      findPattern: "cat|dog",
      useRegex: true,
      caseSensitive: true,
      wholeWord: true,
    });
    const regex = options.getFindPatternRegex();

    expect("cat dog".match(regex)).toEqual(["cat", "dog"]);
    expect("catapult hotdog".match(regex)).toBeNull();
  });

  it("reruns an active search when PCRE2 is toggled", () => {
    lumine.config.set("search-panel.enablePCRE2", false);
    const view = {
      updateEngineOptionButtons: jasmine.createSpy("updateEngineOptionButtons"),
      search: jasmine.createSpy("search").and.returnValue(Promise.resolve()),
    };

    ProjectFindView.prototype.togglePCRE2Option.call(view);

    expect(lumine.config.get("search-panel.enablePCRE2")).toBe(true);
    expect(view.updateEngineOptionButtons).toHaveBeenCalled();
    expect(view.search).toHaveBeenCalledWith({ onlyRunIfActive: true });
  });

  it("uses the visible path field for projectSearch when the path argument is omitted", async () => {
    jasmine.useRealClock();
    jasmine.attachToDOM(lumine.workspace.getElement());
    const main = (await lumine.packages.activatePackage("search-panel")).mainModule;
    try {
      main.createProjectFindView();
      const view = main.projectFindView;
      const control = main.provideSearchControl();
      const draft = "src/**,!src/vendor/**";
      spyOn(view, "showResultPane").and.resolveTo();
      const search = spyOn(view.model, "search").and.resolveTo();
      view.setDirectories([process.cwd()]);
      const folder = view.pathsEditor.getText();

      await control.projectSearch("omitted path");
      expect(search.calls.mostRecent().args.slice(0, 2)).toEqual(["omitted path", folder]);

      await control.projectSearch("manual path", draft);
      expect(view.pathsEditor.getText()).toBe(draft);
      expect(search.calls.mostRecent().args.slice(0, 2)).toEqual(["manual path", draft]);

      await control.projectSearch("empty path", "");
      expect(view.pathsEditor.getText()).toBe("");
      expect(search.calls.mostRecent().args.slice(0, 2)).toEqual(["empty path", ""]);
    } finally {
      await lumine.packages.deactivatePackage("search-panel");
    }
  });
});
