const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const etch = require("@lumine-code/etch");
const FindOptions = require("../../lib/find-options");
const ResultsModel = require("../../lib/results-model");
const ResultsView = require("../../lib/results-view");

describe("Project result navigation during file updates", () => {
  let model, view, list;

  beforeEach(async () => {
    etch.setScheduler(lumine.views);
    model = new ResultsModel(
      new FindOptions({ leadingContextLineCount: 0, trailingContextLineCount: 0 }),
      {},
    );
    view = new ResultsView({ model });
    view.element.style.cssText = "width:640px;height:176px";
    list = view.refs.listView;
    globalThis.attachToDOM(view.element);
    view.refs.dummyResultPathRowView.element.style.height = "29px";
    view.refs.dummyMatchRowView.element.style.height = "19px";
    await view.invalidateItemHeights();
    assert.ok(list.element.clientHeight > 0);
    assert.notEqual(view.pathRowHeight, view.matchRowHeight);
  });

  afterEach(async () => {
    await view.destroy();
    model.destroy();
  });

  function publish(filePath, count = 4) {
    const matches = Array.from({ length: count }, (_, row) => ({
      lineText: "hit " + row,
      matchText: "hit",
      range: [
        [row, 0],
        [row, 3],
      ],
    }));
    model.setResult(filePath, ResultsModel.Result.create({ filePath, matches }));
  }

  it("measures a populated pane once when it first obtains real heights", async (t) => {
    publish("opened.txt", 1000);
    const height = t.mock.method(ResultsView.prototype, "getRowHeight");
    const second = new ResultsView({ model });
    try {
      const port = second.refs.listView.element;
      assert.equal(height.mock.calls.filter(({ this: owner }) => owner === second).length, 0);
      second.element.style.cssText = "width:640px;height:176px";
      globalThis.attachToDOM(second.element);
      assert.ok(port.clientHeight > 0);
      await second.invalidateItemHeights();
      assert.equal(height.mock.calls.filter(({ this: owner }) => owner === second).length, 1001);
      assert.equal(port.querySelector(".path-row").dataset.filePath, "opened.txt");
      assert.equal(port.querySelector(".match-row").dataset.matchLineNumber, "0");
    } finally {
      await second.destroy();
    }
  });

  it("finds a distant click without scanning earlier files and follows moved groups", async (t) => {
    for (let i = 0; i < 500; i++) publish(i + ".txt");
    await etch.update(view);
    await view.selectRow(2401);
    const target = list.element.querySelector(
      '.match-row[data-file-path="480.txt"][data-match-line-number="0"]',
    );
    assert.ok(target);
    const click = () => view.handleClick({ target, button: 2 });
    const earlier = t.mock.method(view.resultRowGroups[200], "displayedRows");
    click();
    assert.equal(earlier.mock.callCount(), 0);
    assert.equal(view.selectedRowIndex, 2401);

    // Click before the new order has painted. Resolve against the live
    // model, including additions and removals from the same batch.
    publish("0.txt", 9);
    model.removeResult("1.txt");
    model.removeResult("2.txt");
    publish("new.txt");
    click();
    assert.equal(view.selectedRowIndex, 2396);
    assert.equal(view.selectedRow().group.data.filePath, "480.txt");
    await etch.update(view);
    model.sorting.current = { sortProjectPaths: async (groups) => groups.toReversed() };
    await view.sortByFile(false);
    assert.equal(view.selectedRowIndex, 101);
    await view.collapseResult();
    assert.equal(view.selectedRowIndex, 100);
    assert.equal(view.selectedRow().group.data.filePath, "480.txt");
    const next = list.element.querySelector(
      '.match-row[data-file-path="479.txt"][data-match-line-number="0"]',
    );
    assert.ok(next);
    view.handleClick({ target: next, button: 2 });
    assert.equal(view.selectedRowIndex, 102);
    assert.equal(view.selectedRow().group.data.filePath, "479.txt");
  });

  it("walks at most one page of mixed row heights while a new projection is pending", async (t) => {
    for (let i = 0; i < 500; i++) publish(i + ".txt");
    await etch.update(view);
    await view.selectRow(2152);
    const height = t.mock.method(view, "getRowHeight");
    for (const direction of [1, -1]) {
      const target =
        list.itemOffsets[view.selectedRowIndex] + direction * list.safeViewportHeight();
      const row = list.items[list.firstVisibleItemIndex(target)];
      if (direction > 0) publish("last.txt");
      else publish("0.txt", 50);
      height.mock.resetCalls();
      const paint = direction > 0 ? view.pageDown() : view.pageUp();
      assert.ok(height.mock.callCount() < 20, "Paging should skip the preceding files");
      assert.ok(view.selectedRow() === row, "Paging should reach the same result as a stable list");
      await paint;
      assert.ok(
        list.items[view.selectedRowIndex] === row,
        "The same result should be selected after layout",
      );
    }
  });

  it("keeps measurement probes unchanged on append and reads updated heights on resize", async (t) => {
    publish("start.txt", 100);
    await etch.update(view);
    const probe = view.refs.dummyMatchRowView;
    const update = t.mock.method(probe, "update");
    publish("end.txt");
    model.getFindOptions().set({ replacePattern: "draft" });
    await etch.update(view);
    assert.equal(update.mock.callCount(), 0);
    probe.element.style.height = "31px";
    await view.invalidateItemHeights();
    assert.equal(list.itemOffsets[2] - list.itemOffsets[1], 31);
  });

  for (const [down, up] of [
    ["pageDown", "pageUp"],
    ["moveDown", "moveUp"],
  ]) {
    it(`advances through context taller than a page with ${down} and ${up}`, async () => {
      const context = Array(256).fill("surrounding text");
      model.getFindOptions().set({
        leadingContextLineCount: context.length,
        trailingContextLineCount: context.length,
      });
      const filePath = "context.txt";
      const matches = [500, 1500].map((row) => ({
        lineText: "hit",
        matchText: "hit",
        range: [
          [row, 0],
          [row, 3],
        ],
        leadingContextLines: context,
        trailingContextLines: context,
      }));
      model.setResult(filePath, ResultsModel.Result.create({ filePath, matches }));
      await etch.update(view);
      assert.equal(view.resultRows.length, 1027);
      assert.equal(view.selectedRowIndex, 0);
      await view[up]();
      assert.equal(view.selectedRowIndex, 0);
      await view[down]();
      assert.equal(view.selectedRow().data.lineNumber, 500);
      await view[down]();
      assert.equal(view.selectedRow().data.lineNumber, 1500);
      await view[down]();
      assert.equal(view.selectedRow().data.lineNumber, 1500);
      assert.ok(view.isAtBottom());
      await view[up]();
      assert.equal(view.selectedRow().data.lineNumber, 500);
      await view[up]();
      assert.equal(view.selectedRowIndex, 0);
      assert.equal(view.getScrollTop(), 0);

      // Move across a file boundary while the last append is still pending.
      await view.selectRow(770);
      publish("another.txt");
      await view[down]();
      assert.equal(view.selectedRowIndex, 1027);
      assert.equal(view.selectedRow().group.data.filePath, "another.txt");
      await view[up]();
      assert.equal(view.selectedRow().data.lineNumber, 1500);
    });
  }
});
