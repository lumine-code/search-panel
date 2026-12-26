const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Project result rows", () => {
  let model, view, Result, etch;

  function result(filePath, count, start = 1) {
    return Result.create({
      filePath,
      matches: Array.from({ length: count }, (_, i) => {
        const row = start + i * 3;
        return {
          range: [
            [row, 0],
            [row, 3],
          ],
          lineText: "hit " + row,
          matchText: "hit",
          leadingContextLines: ["before"],
          trailingContextLines: ["after"],
        };
      }),
    });
  }

  beforeEach(async () => {
    const FindOptions = require("../../lib/find-options");
    const ResultsModel = require("../../lib/results-model");
    const ResultsView = require("../../lib/results-view");
    Result = ResultsModel.Result;
    etch = require("@lumine-code/etch");
    model = new ResultsModel(
      new FindOptions({ leadingContextLineCount: 0, trailingContextLineCount: 0 }),
    );
    view = new ResultsView({ model });
    view.element.style.height = "160px";
    view.element.style.width = "640px";
    globalThis.attachToDOM(view.element);
    await view.invalidateItemHeights();
  });

  afterEach(async () => {
    await view?.destroy();
    model?.destroy();
  });

  it(
    "appends, sorts, folds and expands 180001 rows including trailing context",
    { timeout: 30000 },
    async () => {
      model.getFindOptions().trailingContextLineCount = 1;
      await view.didAddResult({ result: result("many.txt", 90000) });
      assert.equal(view.resultRows.length, 180001);
      await view.sortByFile();
      await view.collapseAllResults();
      assert.equal(view.resultRows.length, 1);
      await view.expandAllResults();
      assert.equal(view.resultRows.length, 180001);
      await view.moveToBottom();
      assert.equal(view.selectedRow().data.lineNumber, 269998);
      assert.ok(view.refs.listView.refs.list.children.length < 100);
    },
  );

  it(
    "bounds highlights and replacement previews on a line with 50000 matches",
    { timeout: 30000 },
    async (t) => {
      const lineText = "x".repeat(50000);
      const previewReplacement = t.mock.fn(() => "y");
      const dense = Result.create({
        filePath: "dense.txt",
        matches: Array.from({ length: lineText.length }, (_, column) => ({
          range: [
            [0, column],
            [0, column + 1],
          ],
          matchText: "x",
          lineText,
        })),
        previewReplacement,
      });
      model.getFindOptions().set({ replacePattern: "y" });
      model.addResult(dense.filePath, dense);
      await view.selectRow(1);
      const preview = view.refs.listView.element.querySelector(".match-row .preview");
      assert.equal(view.selectedRow().data.matches.length, 50000);
      assert.ok(preview.children.length < 200);
      assert.ok(preview.textContent.includes("more matches"));
      assert.ok(previewReplacement.mock.callCount() > 0);
      assert.ok(previewReplacement.mock.callCount() < 100);
      const copy = t.mock.method(lumine.clipboard, "write", () => {});
      view.copyResult();
      assert.deepEqual(globalThis.callArgs(copy), [[lineText]]);
    },
  );

  it("keeps a distant match visible without cutting through a surrogate pair", async () => {
    const prefix = "A".repeat(3000) + "🦉" + "B".repeat(1023);
    const lineText = prefix + "hit" + "🐈".repeat(3000);
    const long = Result.create({
      filePath: "long.txt",
      matches: [
        {
          range: [
            [0, prefix.length],
            [0, prefix.length + 3],
          ],
          matchText: "hit",
          lineText,
        },
      ],
    });
    model.addResult(long.filePath, long);
    await view.selectRow(1);
    const preview = view.refs.listView.element.querySelector(".match-row .preview");
    assert.equal(preview.textContent.isWellFormed(), true);
    assert.ok(preview.textContent.length < 2100);
    assert.equal(preview.querySelector(".match").textContent, "hit");
    assert.equal(preview.textContent.startsWith("…"), true);
    assert.equal(preview.textContent.endsWith("…"), true);
  });

  it("keeps the selected file and source line through sorting and changes to surrounding rows", async (t) => {
    model.addResult("b.txt", result("b.txt", 2));
    model.addResult("a.txt", result("a.txt", 3));
    await view.selectRow(2);
    const selected = view.selectedRow();
    await view.sortByFile();
    assert.equal(view.selectedRow(), selected);
    const open = t.mock.method(view, "openResult", async () => {});
    await view.confirmResult();
    assert.equal(open.mock.calls.at(-1).arguments[0], selected);
    model.getFindOptions().leadingContextLineCount = 1;
    await view.contextLinesChanged();
    assert.equal(view.selectedRow().group.result.filePath, "b.txt");
    assert.equal(view.selectedRow().data.lineNumber, 4);
    model.setResult("b.txt", result("b.txt", 3, 4));
    await etch.update(view);
    assert.equal(view.selectedRow().data.lineNumber, 4);
    assert.deepEqual(view.rowGroupLengths, [7, 7]);
    model.removeResult("a.txt");
    await etch.update(view);
    assert.equal(view.selectedRow().data.lineNumber, 4);
    assert.deepEqual(view.rowGroupLengths, [7]);
    assert.equal(view.refs.listView.items.length, 7);
    await view.collapseAllResults();
    assert.equal(view.selectedRow().group.result.filePath, "b.txt");
    assert.equal(view.selectedRow().group.data.isCollapsed, true);
  });

  it("does not restore a confirmed match's old scroll position after Home", async (t) => {
    await view.didAddResult({ result: result("many.txt", 500) });
    await view.selectRow(250);
    t.mock.method(view, "openResult", async () => {});
    await view.confirmResult();
    assert.ok(view.getScrollTop() > 0);
    await view.moveToTop();
    await etch.update(view);
    assert.equal(view.getScrollTop(), 0);
    assert.equal(view.selectedRowIndex, 0);
  });

  it("uses cached row offsets for selection and paging until the result set changes", async (t) => {
    await view.didAddResult({ result: result("many.txt", 10000) });
    const list = view.refs.listView;
    const original = list.items;
    const height = t.mock.method(view, "getRowHeight");
    const rebuild = t.mock.method(list, "rebuildItemOffsets");
    await view.selectRow(8000);
    assert.equal(
      list.element.querySelector(".selected").dataset.matchLineNumber,
      String(view.selectedRow().data.lineNumber),
    );
    await view.pageDown();
    assert.ok(view.selectedRowIndex > 8000);
    assert.equal(list.items, original);
    assert.equal(list.element.querySelectorAll(".selected").length, 1);
    assert.equal(list.items[view.selectedRowIndex], view.selectedRow());
    assert.equal(
      list.element.querySelector(".selected").dataset.matchLineNumber,
      String(view.selectedRow().data.lineNumber),
    );
    assert.ok(height.mock.callCount() < 10);
    assert.equal(rebuild.mock.callCount(), 0);
    height.mock.resetCalls();
    await view.didAddResult({ result: result("next.txt", 2) });
    assert.equal(height.mock.callCount(), 3);
    assert.equal(list.itemOffsets.length, view.resultRows.length + 1);
  });
});
