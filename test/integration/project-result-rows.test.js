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

  it("reuses dense preview spans while refreshing text, selection and the click target before paint", async (t) => {
    const matches = [];
    for (let row = 0; row < 300; row++) {
      const prefix = "row" + row + ": ";
      const count = 16 + (row % 3);
      const lineText = prefix + "hit ".repeat(count);
      for (let hit = 0; hit < count; hit++) {
        const column = prefix.length + 4 * hit;
        matches.push({
          range: [
            [row, column],
            [row, column + 3],
          ],
          lineText,
          matchText: "hit",
        });
      }
    }
    await view.didAddResult({ result: Result.create({ filePath: "dense.txt", matches }) });
    const list = view.refs.listView;
    const port = list.element;
    const rows = () => [...port.querySelectorAll(".match-row")];
    const held = rows()[0];
    held.setAttribute("data-context-menu-hover", "");
    const firstLine = held.dataset.matchLineNumber;
    const spans = new Set(rows().map((row) => row.querySelector(".match")));
    const jump = (index) => {
      port.scrollTop = list.itemOffsets[index];
      list.updateViewport();
    };
    jump(120);
    assert.equal(held.dataset.matchLineNumber, firstLine);
    assert.equal(held.isConnected, false);
    assert.ok(rows().some((row) => spans.has(row.querySelector(".match"))));
    for (const row of rows()) {
      const n = Number(row.dataset.matchLineNumber);
      assert.equal(row.querySelector(".line-number").textContent, String(n + 1));
      assert.ok(row.querySelector(".preview").textContent.startsWith("row" + n + ": "));
      assert.equal(row.querySelectorAll(".match").length, 16 + (n % 3));
      assert.equal(row.dataset.filePath, "dense.txt");
    }
    const selected = port.querySelector('[data-match-line-number="119"]');
    assert.ok(selected);
    await view.selectRow(120);
    assert.equal(selected.classList.contains("selected"), true);
    const present = t.mock.method(list, "presentItem");
    jump(123);
    assert.ok(present.mock.callCount() < rows().length);
    jump(240);
    const target = port.querySelector('[data-match-line-number="239"] .match');
    view.handleClick({ target, button: 2 });
    assert.equal(view.selectedRow().data.lineNumber, 239);
    assert.equal(view.selectedRow().group.data.filePath, "dense.txt");
    await etch.update(list);
    assert.equal(port.querySelector(".selected").dataset.matchLineNumber, "239");
  });

  it("rebinds dense replacement previews when jumping between files in either direction", async () => {
    model.getFindOptions().set({ replacePattern: "new" });
    for (const filePath of ["first.txt", "second.txt"]) {
      const matches = Array.from({ length: 100 * 12 }, (_, index) => {
        const row = Math.floor(index / 12);
        const start = (index % 12) * 2;
        return {
          range: [
            [row, start],
            [row, start + 1],
          ],
          matchText: "x",
          lineText: "x ".repeat(12),
        };
      });
      const result = Result.create({
        filePath,
        matches,
        previewReplacement: (index, replacement) => [filePath, index, replacement].join("/"),
      });
      await view.didAddResult({ result });
    }
    const list = view.refs.listView;
    const jump = (file, lineNumber) => {
      const index = file * 101 + 1 + lineNumber;
      list.element.scrollTop = list.itemOffsets[index];
      list.updateViewport();
      const row = list.element.querySelector('[data-match-line-number="' + lineNumber + '"]');
      const path = file === 0 ? "first.txt" : "second.txt";
      assert.equal(row.dataset.filePath, path);
      assert.equal(row.querySelectorAll(".replacement").length, 12);
      assert.equal(
        row.querySelector(".replacement").textContent,
        path + "/" + lineNumber * 12 + "/new",
      );
      assert.equal(row.querySelector(".match").textContent, "x");
      return row;
    };
    const first = jump(0, 20);
    const second = jump(1, 60);
    assert.equal(first, second);
    const pressed = second.querySelector(".replacement");
    pressed.tabIndex = -1;
    pressed.focus({ preventScroll: true });
    assert.equal(document.activeElement, pressed);
    const earlier = jump(0, 20);
    assert.notEqual(earlier, second);
    assert.equal(second.dataset.filePath, "second.txt");
    assert.equal(pressed.textContent, "second.txt/720/new");
    assert.equal(pressed.isConnected, false);
    await view.selectRow(21);
    assert.equal(earlier.classList.contains("selected"), true);
    assert.equal(view.selectedRow().group.data.filePath, "first.txt");
  });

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
