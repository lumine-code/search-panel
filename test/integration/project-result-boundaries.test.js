const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

describe("Native project result boundaries", () => {
  let main, directory, workspaceElement, wasConnected;

  beforeEach(async (t) => {
    for (const method of ["openExternal", "openPath", "showItemInFolder", "openApplication"])
      t.mock.method(lumine.shell, method, async () => {});
    t.mock.method(lumine.application, "openWindow", async () => {});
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
    assert.equal(main.resultsModel.getMatchCount(), count);
    const pane = lumine.workspace.paneForURI("lumine://search-panel/project-results");
    const view = pane.itemForURI("lumine://search-panel/project-results").refs.resultsView;
    assert.equal(view.resultRowGroups.length, 1);
    assert.equal(view.resultRowGroups[0]?.rows.length, count + 1);
    return view;
  }

  it(
    "builds the reported fifty-thousand-match file without argument overflow",
    { timeout: 30000 },
    async () => {
      await searchRows(50000);
    },
  );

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
    assert.equal(view.refs.listView.element.querySelectorAll(".match").length, 64);
    assert.equal(main.resultsModel.getMatchCount(), 128);
    await main.resultsModel.replace("changed", [file]);
    assert.equal(fs.readFileSync(file, "utf8"), "changed ".repeat(128));
  });

  it("refreshes file and match totals when a finished search gains, updates or loses results", async () => {
    const view = await searchRows(3);
    const { model, paneItem } = view;
    const file = model.getPaths()[0];
    const original = model.getResult(file);
    model.setResult(file, { ...original, matches: original.matches.slice(0, 1), matchCount: 1 });
    await lumine.views.getNextUpdatePromise();
    assert.equal(paneItem.refs.previewCount.textContent, "1 result found in 1 file");
    model.removeResult(file);
    await lumine.views.getNextUpdatePromise();
    assert.ok(paneItem.refs.previewCount.textContent.includes("No results found"));
    assert.equal(paneItem.element.classList.contains("no-results"), true);
    model.addResult(file, original);
    await lumine.views.getNextUpdatePromise();
    assert.equal(paneItem.refs.previewCount.textContent, "3 results found in 1 file");
    assert.equal(paneItem.element.classList.contains("no-results"), false);
  });

  it("signals a handled result boundary without requiring a scroll or selection change", async (t) => {
    const view = await searchRows(1);
    await view.selectRow(1);
    const reveal = t.mock.method(lumine.scrollbars, "reveal", () => {});
    const before = view.refs.listView.element.scrollTop;
    lumine.commands.dispatch(view.element, "core:move-down");
    assert.equal(view.selectedRowIndex, 1);
    assert.equal(view.refs.listView.element.scrollTop, before);
    assert.ok(
      ((calls, expected) => calls.some((call) => isDeepStrictEqual(call.arguments, expected)))(
        reveal.mock.calls,
        [view.refs.listView.element],
      ),
    );
    reveal.mock.resetCalls();
    view.element.dispatchEvent(new KeyboardEvent("keydown", { key: "q", bubbles: true }));
    assert.equal(reveal.mock.callCount(), 0);
  });

  it("uses each capture when replacing several includes across owned files", async () => {
    const first = path.join(directory, "first.c");
    const second = path.join(directory, "second.c");
    fs.writeFileSync(first, "#include <mousepad/private.h>\n#include <mousepad/application.h>\n");
    fs.writeFileSync(second, "#include <mousepad/other.h>\n");
    main.projectFindView.findEditor.setText("#include <(mousepad/.*)>");
    main.resultsModel.getFindOptions().set({ useRegex: true });
    await main.projectFindView.search();
    assert.equal(main.resultsModel.getMatchCount(), 3);
    await main.resultsModel.replace('#include "$1"', [first, second]);
    assert.equal(
      fs.readFileSync(first, "utf8"),
      '#include "mousepad/private.h"\n#include "mousepad/application.h"\n',
    );
    assert.equal(fs.readFileSync(second, "utf8"), '#include "mousepad/other.h"\n');
  });
});
