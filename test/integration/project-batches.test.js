const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const etch = require("@lumine-code/etch");
const FindOptions = require("../../lib/find-options");
const ResultsModel = require("../../lib/results-model");
const ResultsView = require("../../lib/results-view");

describe("Batched project result changes", () => {
  let model, view, list;

  beforeEach(async () => {
    etch.setScheduler(lumine.views);
    model = new ResultsModel(
      new FindOptions({ leadingContextLineCount: 0, trailingContextLineCount: 1 }),
      {},
    );
    view = new ResultsView({ model });
    view.element.style.cssText = "width:640px;height:176px";
    list = view.refs.listView;
    globalThis.attachToDOM(view.element);
    await view.invalidateItemHeights();
    assert.ok(list.element.clientHeight > 0 && view.matchRowHeight > 3);
  });

  afterEach(async () => {
    await view.destroy();
    model.destroy();
  });

  function publish(filePath, count = 2, draft = "original") {
    const matches = Array.from({ length: count }, (_, row) => ({
      lineText: `hit ${row} in ${draft}`,
      matchText: "hit",
      range: [
        [row, 0],
        [row, 3],
      ],
      trailingContextLines: ["after"],
    }));
    model.setResult(filePath, ResultsModel.Result.create({ filePath, matches }));
  }

  it("expands only the last draft and handles a click before the next paint", async (t) => {
    publish("a.js");
    await etch.update(view);
    const row = list.element.querySelector('.match-row[data-match-line-number="1"]');
    assert.ok(row);
    const generate = t.mock.method(view.resultRowGroups[0], "generateRows");
    for (let i = 0; i < 10; i++) {
      publish("a.js", 100, "draft-" + i);
      assert.equal(view.hasSelectedResult(), true);
    }
    assert.equal(generate.mock.callCount(), 0);
    view.handleClick({ target: row, button: 2 });
    assert.equal(view.selectedRow().data.matches[0].lineText, "hit 1 in draft-9");
    await etch.update(view);
    assert.equal(generate.mock.callCount(), 1);
    assert.ok(list.element.querySelector(".match-row.selected").textContent.includes("draft-9"));
  });

  it("removes a selected run in one projection and skips trailing context on fallback", async (t) => {
    for (let i = 0; i < 120; i++) publish(i + ".txt");
    await etch.update(view);
    await view.moveToBottom();
    const top = list.itemOffsets[81] + 3;
    view.setScrollTop(top);
    const anchor = list.element.querySelector('[data-file-path="20.txt"].match-row');
    assert.ok(anchor);
    const rebuild = t.mock.method(view, "rebuildDisplayedRows");
    for (let i = 119; i >= 60; i--) {
      model.removeResult(i + ".txt");
      assert.equal(view.hasSelectedResult(), true);
    }
    publish("59.txt", 5);
    assert.equal(rebuild.mock.callCount(), 0);
    await etch.update(view);
    assert.equal(rebuild.mock.callCount(), 1);
    assert.equal(view.selectedRow().group.data.filePath, "59.txt");
    assert.equal(view.selectedRow().data.lineNumber, 4);
    assert.ok(view.selectedRow().data.matches);
    assert.ok(anchor.isConnected);
    assert.equal(view.getScrollTop(), top);
    assert.equal(view.resultRowGroups.length, 60);
  });

  it("sorts only surviving groups when a file leaves and returns before paint", async (t) => {
    for (const file of ["first", "second", "third"]) publish(file);
    await etch.update(view);
    await view.selectRow(1);
    const old = view.selectedRow().group;
    const generate = t.mock.method(old, "generateRows");
    publish("first", 300);
    model.removeResult("first");
    model.removeResult("second");
    publish("first", 3);
    const sort = t.mock.fn(async (groups) => groups.toReversed());
    model.sorting.current = { sortProjectPaths: sort };
    await view.sortByFile(false);
    assert.equal(sort.mock.callCount(), 1);
    const [groups] = sort.mock.calls[0].arguments;
    assert.deepEqual(
      groups.map((group) => group.data.filePath),
      ["third", "first"],
    );
    assert.ok(!groups.includes(old));
    assert.equal(generate.mock.callCount(), 0);
    assert.equal(view.selectedRow().group.data.filePath, "third");
    assert.equal(view.selectedRow().data.lineNumber, undefined);
    assert.equal(view.selectedRowIndex, 5);
    assert.deepEqual(view.rowGroupLengths, [5, 4]);
    model.removeResult("first");
    model.removeResult("third");
    assert.equal(view.hasSelectedResult(), false);
    assert.equal(view.selectedRow(), undefined);
    await etch.update(view);
    assert.equal(list.items.length, 0);
  });

  it("does not expand a pending file revision while collapsing its group", async (t) => {
    publish("a.js");
    await etch.update(view);
    const generate = t.mock.method(view.resultRowGroups[0], "generateRows");
    publish("a.js", 1000, "discarded");
    await view.collapseAllResults();
    assert.equal(generate.mock.callCount(), 0);
    assert.equal(list.items.length, 1);
    publish("a.js", 3, "latest");
    await view.expandAllResults();
    assert.equal(generate.mock.callCount(), 1);
    assert.equal(list.items.length, 5);
    assert.equal(list.items[1].data.matches[0].lineText, "hit 0 in latest");
  });

  it("keeps the reading position on repeated sort and expand commands", async (t) => {
    publish("a.js", 1000);
    publish("b.js");
    await etch.update(view);
    const top = list.itemOffsets[800] + 2;
    view.setScrollTop(top);
    const rebuild = t.mock.method(list, "rebuildItemOffsets");
    await view.sortByFile();
    await view.expandAllResults();
    assert.equal(view.getScrollTop(), top);
    assert.equal(rebuild.mock.callCount(), 0);
  });
});
