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
    const FindOptions = require("../lib/find-options");
    const ResultsModel = require("../lib/results-model");
    const ResultsView = require("../lib/results-view");
    Result = ResultsModel.Result;
    etch = require("@lumine-code/etch");
    model = new ResultsModel(
      new FindOptions({ leadingContextLineCount: 0, trailingContextLineCount: 0 }),
    );
    view = new ResultsView({ model });
    view.element.style.height = "160px";
    view.element.style.width = "640px";
    jasmine.attachToDOM(view.element);
    await view.invalidateItemHeights();
  });

  afterEach(async () => {
    await view?.destroy();
    model?.destroy();
  });

  it("appends, sorts, folds and expands 180001 rows including trailing context", async () => {
    model.getFindOptions().trailingContextLineCount = 1;
    await view.didAddResult({ result: result("many.txt", 90000) });
    expect(view.resultRows.length).toBe(180001);
    await view.sortByFile();
    await view.collapseAllResults();
    expect(view.resultRows.length).toBe(1);
    await view.expandAllResults();
    expect(view.resultRows.length).toBe(180001);
    await view.moveToBottom();
    expect(view.selectedRow().data.lineNumber).toBe(269998);
    expect(view.refs.listView.refs.list.children.length).toBeLessThan(100);
  }, 30000);

  it("bounds highlights and replacement previews on a line with 50000 matches", async () => {
    const lineText = "x".repeat(50000);
    const previewReplacement = jasmine.createSpy("previewReplacement").and.returnValue("y");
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
    expect(view.selectedRow().data.matches.length).toBe(50000);
    expect(preview.children.length).toBeLessThan(200);
    expect(preview.textContent).toContain("more matches");
    expect(previewReplacement.calls.count()).toBeGreaterThan(0);
    expect(previewReplacement.calls.count()).toBeLessThan(100);
    const copy = spyOn(lumine.clipboard, "write");
    view.copyResult();
    expect(copy).toHaveBeenCalledOnceWith(lineText);
  }, 30000);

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
    expect(preview.textContent.isWellFormed()).toBeTrue();
    expect(preview.textContent.length).toBeLessThan(2100);
    expect(preview.querySelector(".match").textContent).toBe("hit");
    expect(preview.textContent.startsWith("…")).toBeTrue();
    expect(preview.textContent.endsWith("…")).toBeTrue();
  });

  it("keeps the selected file and source line through sorting and changes to surrounding rows", async () => {
    model.addResult("b.txt", result("b.txt", 2));
    model.addResult("a.txt", result("a.txt", 3));
    await view.selectRow(2);
    const selected = view.selectedRow();
    await view.sortByFile();
    expect(view.selectedRow()).toBe(selected);
    const open = spyOn(view, "openResult").and.resolveTo();
    await view.confirmResult();
    expect(open.calls.mostRecent().args[0]).toBe(selected);
    model.getFindOptions().leadingContextLineCount = 1;
    await view.contextLinesChanged();
    expect(view.selectedRow().group.result.filePath).toBe("b.txt");
    expect(view.selectedRow().data.lineNumber).toBe(4);
    model.setResult("b.txt", result("b.txt", 3, 4));
    await etch.update(view);
    expect(view.selectedRow().data.lineNumber).toBe(4);
    expect(view.rowGroupLengths).toEqual([7, 7]);
    model.removeResult("a.txt");
    await etch.update(view);
    expect(view.selectedRow().data.lineNumber).toBe(4);
    expect(view.rowGroupLengths).toEqual([7]);
    expect(view.refs.listView.items.length).toBe(7);
    await view.collapseAllResults();
    expect(view.selectedRow().group.result.filePath).toBe("b.txt");
    expect(view.selectedRow().group.data.isCollapsed).toBeTrue();
  });

  it("does not restore a confirmed match's old scroll position after Home", async () => {
    await view.didAddResult({ result: result("many.txt", 500) });
    await view.selectRow(250);
    spyOn(view, "openResult").and.resolveTo();
    await view.confirmResult();
    expect(view.getScrollTop()).toBeGreaterThan(0);
    await view.moveToTop();
    await etch.update(view);
    expect(view.getScrollTop()).toBe(0);
    expect(view.selectedRowIndex).toBe(0);
  });

  it("uses cached row offsets for selection and paging until the result set changes", async () => {
    await view.didAddResult({ result: result("many.txt", 10000) });
    const list = view.refs.listView;
    const original = list.items;
    const height = spyOn(view, "getRowHeight").and.callThrough();
    const rebuild = spyOn(list, "rebuildItemOffsets").and.callThrough();
    await view.selectRow(8000);
    await view.pageDown();
    expect(view.selectedRowIndex).toBeGreaterThan(8000);
    expect(list.items).toBe(original);
    expect(list.items[8000].isSelected).toBeFalse();
    expect(list.items[view.selectedRowIndex].isSelected).toBeTrue();
    expect(list.element.querySelector(".selected").dataset.matchLineNumber).toBe(
      String(view.selectedRow().data.lineNumber),
    );
    expect(height.calls.count()).toBeLessThan(10);
    expect(rebuild).not.toHaveBeenCalled();
    await view.didAddResult({ result: result("next.txt", 2) });
    expect(rebuild).toHaveBeenCalled();
    expect(list.itemOffsets.length).toBe(view.resultRows.length + 1);
  });
});
