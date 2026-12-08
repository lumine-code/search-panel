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

  it("uses manual globs for projectSearch even when the path argument is omitted or unchanged", async () => {
    jasmine.useRealClock();
    jasmine.attachToDOM(lumine.workspace.getElement());
    const main = (await lumine.packages.activatePackage("search-panel")).mainModule;
    try {
      main.createProjectFindView();
      const view = main.projectFindView;
      const control = main.provideSearchControl();
      const draft = "src/**,!src/vendor/**";
      const scope = {
        kind: "literal-directory",
        rootPath: process.cwd(),
        relativePath: "{folder}",
      };
      spyOn(view, "showResultPane").and.resolveTo();
      const search = spyOn(view.model, "search").and.resolveTo();
      view.pathsEditor.setText(draft);

      view.setDirectoryScope(scope);
      await control.projectSearch("omitted path");
      expect(view.directoryScope).toBeNull();
      expect(search.calls.mostRecent().args.slice(0, 2)).toEqual(["omitted path", draft]);

      view.setDirectoryScope(scope);
      await control.projectSearch("same path", draft);
      expect(view.directoryScope).toBeNull();
      expect(search.calls.mostRecent().args.slice(0, 2)).toEqual(["same path", draft]);

      view.setDirectoryScope(scope);
      await control.projectSearch("empty path", "");
      expect(view.directoryScope).toBeNull();
      expect(search.calls.mostRecent().args.slice(0, 2)).toEqual(["empty path", ""]);
    } finally {
      await lumine.packages.deactivatePackage("search-panel");
    }
  });
});
