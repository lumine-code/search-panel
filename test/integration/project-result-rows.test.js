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
    model.sorting = {};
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

  it("preserves measured rows, the viewport and an offscreen selection while hidden", async (t) => {
    await view.didAddResult({ result: result("many.txt", 10000) });
    const list = view.refs.listView;
    await view.selectRow(500);
    view.setScrollTop(list.itemOffsets[8000] + 3);
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    const top = view.getScrollTop();
    const first = list.firstVisibleItemIndex(top);
    const before = list.element.querySelector(
      `[data-match-line-number="${list.items[first].data.lineNumber}"]`,
    );
    const rebuild = t.mock.method(list, "rebuildItemOffsets");
    const heights = t.mock.method(view, "getRowHeight");
    assert.ok(before);
    assert.ok(top > 0);
    view.element.style.display = "none";
    await view.invalidateItemHeights();
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    assert.equal(list.element.clientHeight, 0);
    assert.ok(before.isConnected);
    view.element.style.display = "";
    assert.equal(view.getScrollTop(), top);
    assert.equal(list.firstVisibleItemIndex(top), first);
    assert.equal(view.selectedRowIndex, 500);
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    assert.equal(view.getScrollTop(), top);
    assert.ok(before.isConnected);
    assert.equal(rebuild.mock.callCount(), 0);
    assert.equal(heights.mock.callCount(), 0);
  });

  it("keeps unchanged previews on keyboard navigation and a streamed append", async (t) => {
    await view.didAddResult({ result: result("many.txt", 1000) });
    const list = view.refs.listView;
    await view.selectRow(2);
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    const RowView = require("../../lib/result-row-view");
    const update = t.mock.method(RowView.prototype, "update");
    await view.moveDown();
    assert.equal(list.element.querySelectorAll(".selected").length, 1);
    assert.equal(list.element.querySelector(".selected").dataset.matchLineNumber, "7");
    assert.ok(update.mock.callCount() <= 2);
    const old = list.element.querySelector(".selected .match");
    update.mock.resetCalls();
    await view.didAddResult({ result: result("later.txt", 1000) });
    assert.equal(list.element.querySelector(".selected .match"), old);
    assert.ok(
      update.mock.calls.every((call) => call.arguments[0].item.row.group === view.fakeGroup),
    );
    assert.equal(list.itemOffsets.length, view.resultRows.length + 1);
  });

  it("keeps a live file icon while selecting, folding and updating its match count", async (t) => {
    model.addResult("one.js", result("one.js", 2));
    await etch.update(view);
    const port = view.refs.listView.element;
    const icon = port.querySelector(".path-row .icon");
    assert.ok(icon);
    icon.classList.add("test-provider-icon");
    const apply = t.mock.method(lumine.icons, "applyTo");
    const relativize = t.mock.method(lumine.project, "relativizePath");
    await view.selectRow(1);
    await view.collapseResult();
    model.setResult("one.js", result("one.js", 4));
    await etch.update(view);
    assert.equal(port.querySelector(".path-match-number").textContent, "(4 matches)");
    assert.ok(port.querySelector(".list-nested-item.collapsed.selected"));
    await view.expandResult();
    assert.ok(port.querySelector(".path-row .icon") === icon, "Keep the provider's target");
    assert.ok(icon.classList.contains("test-provider-icon"));
    assert.equal(apply.mock.callCount(), 0);
    assert.equal(relativize.mock.callCount(), 0);
    model.removeResult("one.js");
    await etch.update(view);
    assert.equal(icon.isConnected, false);
    model.addResult("two.js", result("two.js", 1));
    await etch.update(view);
    assert.equal(port.querySelector(".path-row .icon").dataset.path, "two.js");
    assert.equal(apply.mock.callCount(), 1);
  });

  it("keeps the first match and its inset when row metrics change while the tab is hidden", async () => {
    await view.didAddResult({ result: result("many.txt", 10000) });
    const list = view.refs.listView;
    const index = 6000;
    const row = list.items[index];
    const baseHeight = view.matchRowHeight;
    view.setScrollTop(list.itemOffsets[index] + 3);
    for (const height of [baseHeight + 5, baseHeight]) {
      view.element.style.display = "none";
      view.refs.dummyMatchRowView.element.style.height = height + "px";
      await view.invalidateItemHeights();
      view.element.style.display = "";
      await view.invalidateItemHeights();
      assert.equal(view.matchRowHeight, height);
      assert.equal(view.getScrollTop(), list.itemOffsets[index] + 3);
      assert.equal(list.items[list.firstVisibleItemIndex(view.getScrollTop())], row);
      assert.ok(list.element.querySelector(`[data-match-line-number="${row.data.lineNumber}"]`));
    }
  });

  it("checks the reading position once per streamed frame and honors a later scroll", async (t) => {
    await view.didAddResult({ result: result("start.txt", 1000) });
    view.scrollToBottom();
    assert.ok(view.getScrollTop() > 0);
    const read = t.mock.method(view, "isAtBottom");
    const follow = t.mock.method(view, "scrollToBottom");
    const append = (prefix) =>
      Promise.all(
        Array.from({ length: 60 }, (_, i) =>
          view.didAddResult({ result: result(prefix + i + ".txt", 1) }),
        ),
      );
    await append("first");
    assert.equal(read.mock.callCount(), 1);
    assert.equal(follow.mock.callCount(), 1);
    assert.equal(view.isAtBottom(), true);
    const next = append("second");
    view.scrollToTop();
    await next;
    assert.equal(view.getScrollTop(), 0);
    assert.equal(follow.mock.callCount(), 1);
  });

  it("merges context without duplicating an adjacent or a repeated line", async () => {
    const source = result("context.txt", 3);
    const [first, second, third] = source.matches;
    source.matches = [first, { ...first }, second, third];
    model.getFindOptions().leadingContextLineCount = 1;
    model.getFindOptions().trailingContextLineCount = 1;
    await view.didAddResult({ result: source });
    assert.deepEqual(
      view.resultRows.slice(1).map((row) => row.data.lineNumber),
      [0, 1, 2, 3, 4, 5, 6, 7, 8],
    );
    assert.equal(view.resultRows[2].data.matches.length, 2);
    const original = view.resultRows[2];
    await view.collapseAllResults();
    await view.expandAllResults();
    assert.equal(view.resultRows[2], original);
    model.getFindOptions().trailingContextLineCount = 0;
    await view.contextLinesChanged();
    assert.deepEqual(
      view.resultRows.slice(1).map((row) => row.data.lineNumber),
      [0, 1, 3, 4, 6, 7],
    );
    assert.equal(view.resultRows[3].data.separator, true);
  });

  it("ignores a stale click after the displayed match has disappeared", async (t) => {
    model.addResult("a.txt", result("a.txt", 3));
    model.addResult("b.txt", result("b.txt", 2));
    await view.selectRow(4);
    const target = view.refs.listView.element.querySelector('[data-file-path="b.txt"].match-row');
    assert.ok(target);
    const confirm = t.mock.method(view, "confirmResult", () => {});
    model.setResult("b.txt", result("b.txt", 1, 100));
    target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    assert.equal(confirm.mock.callCount(), 0);
    assert.equal(view.selectedRow().group.result.filePath, "b.txt");
    await etch.update(view);
    await view.moveDown();
    assert.equal(view.selectedRow().data.lineNumber, 100);
  });

  it("does not expand a collapsed stream until requested and uses the latest result", async () => {
    view.setCollapseNewResults(true);
    const first = result("many.txt", 2000);
    const { matches } = first;
    let reads = 0;
    Object.defineProperty(first, "matches", {
      get() {
        reads++;
        return matches;
      },
    });
    model.addResult("many.txt", first);
    await etch.update(view);
    assert.equal(view.resultRows.length, 1);
    assert.equal(reads, 0);
    assert.equal(view.selectedRow().group.data.matchCount, matches.length);
    model.setResult("many.txt", result("many.txt", 3, 10));
    await view.expandResult();
    assert.equal(view.resultRows.length, 4);
    assert.equal(view.selectedRow().data.lineNumber, 10);
  });

  it("sorts completed scans once and ignores an older order after a new scan", async (t) => {
    const pending = Promise.withResolvers();
    const sort = t.mock.fn(() => pending.promise);
    model.sorting.current = { sortProjectPaths: sort };
    model.inProgressSearchPromise = Promise.resolve();
    await view.didAddResult({ result: result("a", 2) });
    await view.didAddResult({ result: result("b", 1) });
    assert.equal(sort.mock.callCount(), 0);
    model.inProgressSearchPromise = null;
    model.emitter.emit("did-finish-searching");
    await Promise.resolve();
    assert.equal(sort.mock.callCount(), 1);
    const [groups, options] = sort.mock.calls[0].arguments;
    assert.equal(options.getPath(groups[1]), "b");
    view.didClearSearchState();
    pending.resolve(groups.toReversed());
    await Promise.resolve();
    assert.equal(options.signal.aborted, true);
    assert.deepEqual(view.resultRowGroups, []);
    sort.mock.mockImplementation(async (items) => items.toReversed());
    await view.didAddResult({ result: result("c", 1) });
    await view.didAddResult({ result: result("d", 2) });
    await globalThis.conditionPromise(() => view.resultRowGroups[0].result.filePath === "d");
    assert.equal(view.selectedRow().group.result.filePath, "c");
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

  async function showLongPreviews(
    t,
    { replacement = false, font = "monospace", suffix = "; " } = {},
  ) {
    const matches = [];
    for (let row = 0; row < 180; row++) {
      const unit = "symbol = " + String(row).padStart(5, "0") + suffix;
      const lineText = unit.repeat(64);
      for (let i = 0; i < 64; i++) {
        const start = i * unit.length;
        matches.push({
          range: [
            [row, start],
            [row, start + 6],
          ],
          matchText: "symbol",
          lineText,
        });
      }
    }
    const styles = lumine.styles.addStyleSheet(
      `.result-scroll-test .preview {
         font-family: ${font};
         font-size: 13px;
         white-space: pre;
         letter-spacing: normal;
       }`,
      { priority: 10 },
    );
    t.after(() => styles.dispose());
    view.element.classList.add("result-scroll-test");
    if (replacement) model.getFindOptions().set({ replacePattern: "next" });
    await view.didAddResult({
      result: Result.create({
        filePath: "long.txt",
        matches,
        previewReplacement: (index, replacement) => replacement + (index % 64),
      }),
    });
    const list = view.refs.listView;
    const port = list.element;
    port.classList.add("result-scroll-test");
    await etch.update(list);
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    const jump = (line) => {
      port.scrollTop = list.itemOffsets[line + 1];
      list.updateViewport();
      return port.querySelector('[data-match-line-number="' + line + '"] .preview');
    };
    return { list, port, jump };
  }

  it("keeps all preview text and visible hits during a jump and restores styling at rest", async (t) => {
    const { port, jump } = await showLongPreviews(t);
    const preview = jump(80);
    const fullLine = "symbol = 00080; ".repeat(64);
    assert.equal(preview.textContent, fullLine);
    const hits = () => Array.from(preview.querySelectorAll(".match"));
    const visible = () => {
      const edge = port.getBoundingClientRect().right;
      return hits()
        .map((span) => span.getBoundingClientRect())
        .filter((rect) => rect.left < edge)
        .map((rect) => [rect.left, rect.top, rect.width]);
    };
    assert.ok(hits().length < 64);
    assert.ok(hits().at(-1).getBoundingClientRect().left > port.getBoundingClientRect().right);
    const before = visible();
    const width = port.scrollWidth;
    assert.ok(before.length > 0);
    const top = port.scrollTop;
    const first = hits()[0];
    await globalThis.conditionPromise(
      () => hits().length === 64,
      "restore offscreen search decorations",
    );
    assert.equal(preview.textContent, fullLine);
    assert.deepEqual(visible(), before);
    assert.equal(port.scrollWidth, width);
    assert.equal(hits()[0], first);
    assert.equal(port.scrollTop, top);
    assert.equal(port.scrollLeft, 0);
  });

  it("updates short scroll steps without reassigning a menu's row", async (t) => {
    const { list, port, jump } = await showLongPreviews(t);
    const first = jump(80);
    await globalThis.conditionPromise(() => first.querySelectorAll(".match").length === 64);
    const held = port.querySelector('[data-match-line-number="83"]');
    assert.ok(held);
    held.setAttribute("data-context-menu-hover", "");
    const next = jump(82);
    assert.ok(next.querySelectorAll(".match").length < 64);
    assert.equal(next.textContent, "symbol = 00082; ".repeat(64));
    assert.equal(held.isConnected, true);
    assert.equal(held.dataset.matchLineNumber, "83");
    assert.equal(held.querySelector(".preview").textContent, "symbol = 00083; ".repeat(64));
    assert.equal(port.querySelectorAll('[data-match-line-number="83"]').length, 1);
    assert.ok(list.start < 83);
  });

  it("leaves a dense preview intact while more results stream in and the files reorder", async (t) => {
    const { list, port, jump } = await showLongPreviews(t);
    const preview = jump(80);
    const first = preview.querySelector(".match");
    const count = preview.querySelectorAll(".match").length;
    assert.ok(count > 0 && count < 64);
    const timer = list.restoreTimer;
    // Keep the append and the scroll in the same frame.
    const appended = view.didAddResult({ result: result("a.txt", 100) });
    etch.updateSync(view);
    assert.ok(preview.isConnected && first.isConnected);
    assert.equal(preview.querySelectorAll(".match").length, count);
    assert.equal(list.restoreTimer, timer);
    await appended;
    model.sorting.current = { sortProjectPaths: async (groups) => groups.toReversed() };
    await view.sortByFile(false);
    const current = port.querySelector('[data-match-line-number="80"] .preview');
    assert.ok(current === preview, "The same dense preview should stay mounted");
    assert.ok(first === current.querySelector(".match"), "The first visible hit should survive");
    assert.equal(current.querySelectorAll(".match").length, 64);
    assert.equal(list.firstVisibleItemIndex(port.scrollTop), 182);
  });

  it("restores every replacement before a horizontal reveal in the same frame", async (t) => {
    const { list, port, jump } = await showLongPreviews(t, { replacement: true });
    const preview = jump(88);
    const text = Array.from({ length: 64 }, (_, i) => "symbolnext" + i + " = 00088; ").join("");
    assert.equal(preview.textContent, text);
    assert.ok(preview.querySelectorAll(".replacement").length < 64);
    port.scrollLeft = 2400;
    assert.ok(port.scrollLeft > 0);
    list.updateViewport();
    assert.equal(preview.querySelectorAll(".match").length, 64);
    assert.equal(preview.querySelectorAll(".replacement").length, 64);
    assert.equal(preview.textContent, text);
    const next = jump(18);
    assert.equal(next.querySelectorAll(".replacement").length, 64);
    assert.equal(next.querySelectorAll(".replacement")[55].textContent, "next55");
    assert.equal(port.scrollLeft, 2400);
  });

  it("keeps the first replacement and the scroll range stable through rapid drafts", async (t) => {
    const { list, port } = await showLongPreviews(t);
    const options = model.getFindOptions();
    const preview = port.querySelector(".match-row .preview");
    const first = preview.querySelector(".match");
    for (const replacePattern of ["a", "after", "another word"]) {
      options.set({ replacePattern });
      etch.updateSync(view);
      assert.ok(preview.isConnected && first === preview.querySelector(".match"));
      assert.equal(preview.querySelector(".replacement").textContent, replacePattern + "0");
      assert.ok(preview.querySelectorAll(".replacement").length < 64);
    }
    const text = preview.textContent;
    const width = port.scrollWidth;
    const start = first.getBoundingClientRect().left;
    list.restorePreviews();
    assert.equal(preview.querySelectorAll(".replacement").length, 64);
    assert.equal(preview.textContent, text);
    assert.equal(port.scrollWidth, width);
    assert.equal(first.getBoundingClientRect().left, start);
    port.scrollLeft = 1200;
    assert.ok(port.scrollLeft > 0);
    options.set({ replacePattern: "latest" });
    etch.updateSync(view);
    assert.equal(preview.querySelectorAll(".replacement")[63].textContent, "latest63");
    assert.equal(port.scrollLeft, 1200);
  });

  for (const sameFrame of [true, false]) {
    it(`expands just the last hidden draft on a ${sameFrame ? "same-frame" : "later"} return`, async (t) => {
      const { list, port } = await showLongPreviews(t);
      await view.selectRow(81);
      const selected = port.querySelector(".selected");
      assert.ok(selected && port.clientHeight > 0 && port.scrollTop > 0);
      const top = port.scrollTop;
      if (!sameFrame) {
        port.scrollLeft = 1200;
        list.updateViewport();
        assert.ok(port.scrollLeft > 0);
      }
      const left = port.scrollLeft;
      const row = list.items[list.firstVisibleItemIndex(top)];
      const expand = t.mock.method(view.selectedRow().group, "expandReplacement");
      const updates = t.mock.method(require("../../lib/result-row-view").prototype, "update");
      const options = model.getFindOptions();
      view.element.style.display = "none";
      assert.equal(port.clientHeight, 0);
      for (const replacePattern of ["first", "second", "latest"]) {
        options.set({ replacePattern });
        etch.updateSync(view);
      }
      if (!sameFrame) await new Promise(requestAnimationFrame);
      assert.equal(expand.mock.callCount(), 0);
      assert.equal(updates.mock.callCount(), 0);
      assert.ok(selected.isConnected);
      view.element.style.display = "";
      await waitForFrames(() => selected.querySelector(".replacement")?.textContent === "latest0", {
        frames: 4,
      });
      assert.ok(expand.mock.callCount() > 0);
      assert.ok(expand.mock.calls.every((call) => call.arguments[1] === "latest"));
      assert.ok(
        port.querySelector(".selected") === selected,
        "The selected result must stay mounted",
      );
      assert.equal(port.scrollTop, top);
      assert.equal(port.scrollLeft, left);
      assert.equal(list.refs.list.style.contentVisibility, "");
      assert.equal(list.refs.list.style.minWidth, "");
      assert.ok(port.querySelector(`[data-match-line-number="${row.data.lineNumber}"]`));
    });
  }

  it("keeps the final character reachable on an immediate jump to the right edge", async (t) => {
    const { list, port, jump } = await showLongPreviews(t);
    const preview = jump(96);
    assert.ok(preview.querySelectorAll(".match").length < 64);
    port.scrollLeft = port.scrollWidth;
    list.updateViewport();
    assert.equal(preview.querySelectorAll(".match").length, 64);
    assert.equal(port.scrollLeft + port.clientWidth, port.scrollWidth);
    const last = preview.querySelectorAll(".match")[63].getBoundingClientRect();
    const bounds = port.getBoundingClientRect();
    assert.ok(last.left >= bounds.left && last.right <= bounds.right);
  });

  it("keeps variable-width fonts fully decorated even on distant jumps", async (t) => {
    const { jump } = await showLongPreviews(t, { font: "serif" });
    assert.equal(jump(110).querySelectorAll(".match").length, 64);
  });

  it("keeps all hits on lines containing tabs or variable-width characters", async (t) => {
    const { jump } = await showLongPreviews(t, { suffix: "\tź🐈 " });
    const preview = jump(120);
    assert.equal(preview.querySelectorAll(".match").length, 64);
    assert.equal(preview.textContent, "symbol = 00120\tź🐈 ".repeat(64));
  });

  it("cancels a pending restoration on destruction", async (t) => {
    const { list, jump } = await showLongPreviews(t);
    assert.ok(jump(104).querySelectorAll(".match").length < 64);
    const timer = list.restoreTimer;
    assert.notEqual(timer, null);
    const clear = t.mock.method(list.element.ownerDocument.defaultView, "clearTimeout");
    await view.destroy();
    view = null;
    assert.ok(clear.mock.calls.some((call) => call.arguments[0] === timer));
    assert.equal(list.restoreTimer, null);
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

  it("keeps the first visible result anchored when a background sort finishes", async () => {
    await view.didAddResult({ result: result("b", 100) });
    await view.didAddResult({ result: result("a", 100) });
    const list = view.refs.listView;
    view.setScrollTop(list.itemOffsets[40] + 2);
    const top = view.getScrollTop();
    assert.ok(top > 0);
    const index = list.firstVisibleItemIndex(top);
    const anchor = list.items[index];
    const inset = top - list.itemOffsets[index];
    model.sorting.current = { sortProjectPaths: async (groups) => groups.toReversed() };
    await view.sortByFile(false);
    const next = list.firstVisibleItemIndex(view.getScrollTop());
    assert.equal(list.items[next], anchor);
    assert.ok(next > index);
    assert.equal(view.getScrollTop() - list.itemOffsets[next], inset);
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
