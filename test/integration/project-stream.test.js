const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");

describe("Project results during a stream", () => {
  let model, pane, view, list, etch, Result;

  beforeEach(async () => {
    const ResultsModel = require("../../lib/results-model");
    const ResultsPane = require("../../lib/results-pane");
    const FindOptions = require("../../lib/find-options");
    etch = require("@lumine-code/etch");
    etch.setScheduler(lumine.views);
    Result = ResultsModel.Result;
    model = new ResultsModel(
      new FindOptions({ leadingContextLineCount: 0, trailingContextLineCount: 0 }),
      {},
    );
    pane = new ResultsPane({ model, destroyResultsModel() {} });
    view = pane.refs.resultsView;
    list = view.refs.listView;
    view.element.style.cssText = "width:640px;height:160px;flex:none";
    globalThis.attachToDOM(pane.element);
    await view.invalidateItemHeights();
    assert.ok(list.element.clientHeight > 0 && view.matchRowHeight > 3);
  });

  afterEach(async () => {
    await pane?.destroy();
    model?.destroy();
  });

  function publish(filePath, count, first = 0) {
    const matches = Array.from({ length: count }, (_, i) => {
      const line = i + first;
      return {
        range: [
          [line, 0],
          [line, 3],
        ],
        lineText: "hit " + line,
        matchText: "hit",
      };
    });
    model.setResult(filePath, Result.create({ filePath, matches }));
  }

  function position() {
    const top = view.getScrollTop();
    const first = list.firstVisibleItemIndex(top);
    const row = list.items[first];
    return [row.group.data.filePath, row.data.lineNumber, top - list.itemOffsets[first]];
  }

  async function scrollPastSelection() {
    publish("first.txt", 100);
    publish("second.txt", 100);
    await etch.update(view);
    await view.selectRow(1);
    view.setScrollTop(list.itemOffsets[142] + 3);
    assert.deepEqual(position(), ["second.txt", 40, 3]);
    const node = list.element.querySelector('[data-match-line-number="40"]');
    assert.ok(node);
    return node;
  }

  it("publishes one update for several changed files without revealing the offscreen selection", async (t) => {
    const node = await scrollPastSelection();
    const rebuild = t.mock.method(view, "rebuildDisplayedRows");
    const render = t.mock.method(view, "render");
    for (let i = 0; i < 50; i++) {
      publish("first.txt", 100 + i);
      publish("extra" + i + ".txt", 1);
    }
    assert.equal(rebuild.mock.callCount(), 0);
    await etch.update(view);
    assert.equal(rebuild.mock.callCount(), 1);
    assert.equal(render.mock.callCount(), 1);
    assert.equal(list.items.length, 351);
    assert.equal(view.selectedRow().data.lineNumber, 0);
    assert.deepEqual(position(), ["second.txt", 40, 3]);
    assert.ok(node.isConnected, "The visible match should stay mounted");
    assert.equal(pane.refs.previewCount.textContent, "299 results found in 52 files");

    model.removeResult("first.txt");
    await etch.update(view);
    assert.equal(view.selectedRow().group.data.filePath, "second.txt");
    assert.deepEqual(position(), ["second.txt", 40, 3]);
    assert.ok(node.isConnected, "Removing an earlier group should keep the match mounted");
  });

  it("paints the anchored file directly when the final append and sort land together", async (t) => {
    const node = await scrollPastSelection();
    const painted = [];
    const write = list.writeAfterUpdate.bind(list);
    t.mock.method(list, "writeAfterUpdate", () => {
      write();
      painted.push(position());
    });
    publish("last.txt", 300);
    model.sorting.current = {
      sortProjectPaths: async (groups) => [groups[2], groups[0], groups[1]],
    };
    await view.sortByFile(false);
    assert.ok(painted.length > 0);
    for (const snapshot of painted) assert.deepEqual(snapshot, ["second.txt", 40, 3]);
    assert.ok(node.isConnected, "Sorting should retain the same visible result");
    assert.equal(list.items[0].group.data.filePath, "last.txt");
  });

  it("keeps a hidden match anchored through multiple updates and respects newer navigation", async () => {
    await scrollPastSelection();
    pane.element.style.display = "none";
    assert.equal(list.element.clientHeight, 0);
    publish("first.txt", 300);
    await etch.update(view);
    publish("second.txt", 100, 10);
    await etch.update(view);
    pane.element.style.display = "";
    list.updateViewport();
    assert.deepEqual(position(), ["second.txt", 40, 3]);
    assert.ok(list.element.querySelector('[data-match-line-number="40"]'));
    publish("first.txt", 500);
    await view.moveToTop();
    assert.equal(view.getScrollTop(), 0);
    assert.equal(view.selectedRowIndex, 0);
  });

  for (const hidden of [true, false]) {
    it(`honors Home ${hidden ? "while hidden" : "before the first visible frame"} after a file refresh`, async () => {
      await scrollPastSelection();
      pane.element.style.display = "none";
      publish("first.txt", 300);
      await etch.update(view);
      assert.deepEqual(position(), ["second.txt", 40, 3]);
      if (!hidden) pane.element.style.display = "";
      await view.moveToTop();
      pane.element.style.display = "";
      list.updateViewport();
      assert.equal(view.getScrollTop(), 0);
      assert.equal(list.element.scrollTop, 0);
      assert.ok(list.element.querySelector('[data-file-path="first.txt"]'));
    });
  }

  it("keeps held rows stationary until the first replacement row can be painted", async () => {
    const node = await scrollPastSelection();
    model.clearSearchState();
    model.inProgressSearchPromise = Object.assign(Promise.resolve(), { cancel() {} });
    await etch.update(view);
    assert.equal(list.element.inert, true);
    publish("new.txt", 200);
    assert.deepEqual(position(), ["second.txt", 40, 3]);
    assert.ok(node.isConnected, "The held rows should not be scrolled away early");
    await etch.update(view);
    assert.equal(view.getScrollTop(), 0);
    assert.equal(list.element.inert, false);
    assert.equal(list.items[0].group.data.filePath, "new.txt");
  });

  it("keeps a multiline pattern on one line and retires it when a different search starts", async (t) => {
    const pending = Promise.withResolvers();
    pending.promise.cancel = () => pending.resolve("cancelled");
    const scan = t.mock.method(lumine.workspace, "scan", async () => {});
    await model.search("first\r\n<second>", "", "");
    await etch.update(pane);
    const { previewCount } = pane.refs;
    assert.ok(previewCount.textContent.includes("first\\n<second>"));
    assert.equal(previewCount.childElementCount, 0);
    scan.mock.mockImplementation(() => pending.promise);
    const request = model.search("another", "", "");
    try {
      await etch.update(pane);
      assert.equal(previewCount.textContent, "Project search results");
      assert.ok(!pane.element.classList.contains("no-results"));
    } finally {
      pending.resolve();
      await request;
    }
  });

  it("reveals the requested row in the first layout after an unpainted append", async (t) => {
    publish("first.txt", 100);
    await etch.update(view);
    await view.selectRow(1);
    const painted = [];
    const write = list.writeAfterUpdate.bind(list);
    t.mock.method(list, "writeAfterUpdate", () => {
      write();
      painted.push(list.element.querySelector(".match-row.selected")?.dataset.matchLineNumber);
    });
    publish("last.txt", 300);
    await view.moveToBottom();
    assert.ok(painted.length > 0);
    assert.ok(
      painted.every((line) => line === "299"),
      "Only the new destination should paint",
    );
    assert.equal(view.isAtBottom(), true);
  });

  it("keeps the previous empty header and controls steady when repeating a search", async (t) => {
    const stylesheet = lumine.themes.requireStylesheet(
      require.resolve("../../styles/search-panel.css"),
    );
    t.after(() => stylesheet.dispose());
    pane.element.style.width = "200px";
    const query = "missing <literal> & " + "word ".repeat(120);
    const scan = t.mock.method(lumine.workspace, "scan", async () => {});
    await model.search(query, "", "");
    await etch.update(pane);
    const { previewCount, contextControls } = pane.refs;
    const label = previewCount.textContent;
    assert.ok(label.includes(query));
    assert.equal(previewCount.title, query);
    assert.equal(contextControls.style.display, "none");
    const header = previewCount.parentElement;
    const controls = header.querySelector(".preview-controls");
    const height = header.offsetHeight;
    const left = controls.getBoundingClientRect().left;
    assert.ok(height > 0 && previewCount.getBoundingClientRect().right <= left);
    assert.ok(header.scrollWidth > header.clientWidth);

    const pending = Promise.withResolvers();
    pending.promise.cancel = () => pending.resolve("cancelled");
    scan.mock.mockImplementation(() => pending.promise);
    const request = model.search(query, "", "");
    try {
      await etch.update(pane);
      assert.equal(pane.element.ariaBusy, "true");
      assert.ok(pane.element.classList.contains("no-results"));
      assert.equal(previewCount.textContent, label);
      assert.equal(previewCount.title, query);
      assert.equal(contextControls.style.display, "none");
      assert.equal(header.offsetHeight, height);
      assert.equal(controls.getBoundingClientRect().left, left);
      header.scrollLeft = header.scrollWidth;
      assert.ok(
        pane.refs.dontOverrideTab.getBoundingClientRect().right <=
          header.getBoundingClientRect().right + 1,
      );

      publish("new.txt", 1);
      await etch.update(pane);
      assert.ok(!pane.element.classList.contains("no-results"));
      assert.equal(previewCount.title, "1 result found in 1 file");
      assert.equal(contextControls.style.display, "");
    } finally {
      pending.resolve();
      await request;
    }
  });
});
