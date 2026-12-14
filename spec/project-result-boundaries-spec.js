const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

describe("Native project result boundaries", () => {
  let main, directory, workspaceElement, wasConnected;

  beforeEach(async () => {
    jasmine.useRealClock();
    for (const method of ["openExternal", "openPath", "showItemInFolder", "openApplication"])
      spyOn(lumine.shell, method).and.resolveTo();
    spyOn(lumine.application, "openWindow").and.resolveTo();
    workspaceElement = lumine.views.getView(lumine.workspace);
    wasConnected = workspaceElement.isConnected;
    if (!wasConnected) document.body.appendChild(workspaceElement);
    directory = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "search-results-")));
    lumine.project.setPaths([directory]);
    await lumine.packages.activatePackage("language-regex");
    main = (await lumine.packages.activatePackage("search-panel")).mainModule;
    main.createProjectFindView();
  });

  afterEach(async () => {
    for (const item of lumine.workspace.getPaneItems()) {
      if (item.getURI?.()?.startsWith("lumine://search-panel/project-results"))
        await lumine.workspace.paneForItem(item).destroyItem(item);
    }
    if (lumine.packages.isPackageActive("search-panel"))
      await lumine.packages.deactivatePackage("search-panel");
    if (lumine.packages.isPackageLoaded("search-panel"))
      await lumine.packages.unloadPackage("search-panel");
    lumine.project.setPaths([]);
    await lumine.fileWatchClient.settlePendingTeardown();
    if (!wasConnected) workspaceElement.remove();
    const root = fs.realpathSync.native(os.tmpdir());
    const resolved = fs.realpathSync.native(directory);
    const relative = path.relative(root, resolved);
    if (
      !relative ||
      relative === ".." ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    )
      throw new Error("Unsafe owned search cleanup");
    fs.rmSync(resolved, { recursive: true, force: true });
    main = directory = workspaceElement = null;
  });

  async function searchRows(count) {
    fs.writeFileSync(path.join(directory, "rows.txt"), "needle\n".repeat(count));
    main.projectFindView.findEditor.setText("needle");
    await main.projectFindView.search();
    expect(main.resultsModel.getMatchCount()).toBe(count);
    const pane = lumine.workspace.paneForURI("lumine://search-panel/project-results");
    const view = pane.itemForURI("lumine://search-panel/project-results").refs.resultsView;
    expect(view.resultRowGroups.length).toBe(1);
    expect(view.resultRowGroups[0]?.rows.length).toBe(count + 1);
    return view;
  }

  it("builds the reported fifty-thousand-match file without argument overflow", async () => {
    await searchRows(50000);
  }, 30000);

  it("keeps ordinary three-row search grouping intact", async () => {
    await searchRows(3);
  });

  it("replaces even the matches beyond a dense line's preview", async () => {
    const file = path.join(directory, "dense.txt");
    fs.writeFileSync(file, "needle ".repeat(128));
    main.projectFindView.findEditor.setText("needle");
    await main.projectFindView.search();
    const uri = "lumine://search-panel/project-results";
    const view = lumine.workspace.paneForURI(uri).itemForURI(uri).refs.resultsView;
    await waitForFrames(() => view.refs.listView.element.querySelector(".match"));
    expect(view.refs.listView.element.querySelectorAll(".match").length).toBe(64);
    expect(main.resultsModel.getMatchCount()).toBe(128);
    await main.resultsModel.replace("changed", [file]);
    expect(fs.readFileSync(file, "utf8")).toBe("changed ".repeat(128));
  });

  it("refreshes file and match totals when a finished search gains, updates or loses results", async () => {
    const view = await searchRows(3);
    const { model, paneItem } = view;
    const file = model.getPaths()[0];
    const original = model.getResult(file);
    model.setResult(file, { ...original, matches: original.matches.slice(0, 1), matchCount: 1 });
    await lumine.views.getNextUpdatePromise();
    expect(paneItem.refs.previewCount.textContent).toBe("1 result found in 1 file");
    model.removeResult(file);
    await lumine.views.getNextUpdatePromise();
    expect(paneItem.refs.previewCount.textContent).toContain("No results found");
    expect(paneItem.element.classList.contains("no-results")).toBeTrue();
    model.addResult(file, original);
    await lumine.views.getNextUpdatePromise();
    expect(paneItem.refs.previewCount.textContent).toBe("3 results found in 1 file");
    expect(paneItem.element.classList.contains("no-results")).toBeFalse();
  });

  it("signals a handled result boundary without requiring a scroll or selection change", async () => {
    const view = await searchRows(1);
    await view.selectRow(1);
    const reveal = spyOn(lumine.scrollbars, "reveal");
    const before = view.refs.listView.element.scrollTop;
    lumine.commands.dispatch(view.element, "core:move-down");
    expect(view.selectedRowIndex).toBe(1);
    expect(view.refs.listView.element.scrollTop).toBe(before);
    expect(reveal).toHaveBeenCalledWith(view.refs.listView.element);
    reveal.calls.reset();
    view.element.dispatchEvent(new KeyboardEvent("keydown", { key: "q", bubbles: true }));
    expect(reveal).not.toHaveBeenCalled();
  });

  it("uses each capture when replacing several includes across owned files", async () => {
    const first = path.join(directory, "first.c");
    const second = path.join(directory, "second.c");
    fs.writeFileSync(first, "#include <mousepad/private.h>\n#include <mousepad/application.h>\n");
    fs.writeFileSync(second, "#include <mousepad/other.h>\n");
    main.projectFindView.findEditor.setText("#include <(mousepad/.*)>");
    main.resultsModel.getFindOptions().set({ useRegex: true });
    await main.projectFindView.search();
    expect(main.resultsModel.getMatchCount()).toBe(3);
    await main.resultsModel.replace('#include "$1"', [first, second]);
    expect(fs.readFileSync(first, "utf8")).toBe(
      '#include "mousepad/private.h"\n#include "mousepad/application.h"\n',
    );
    expect(fs.readFileSync(second, "utf8")).toBe('#include "mousepad/other.h"\n');
  });
});
