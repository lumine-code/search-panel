const { it } = require("node:test");
const assert = require("node:assert/strict");
const etch = require("@lumine-code/etch");
const FindOptions = require("../lib/find-options");
const ResultsModel = require("../lib/results-model");
const ResultsView = require("../lib/results-view");

const frame = () => new Promise(requestAnimationFrame);
const samples = 12;
const files = 8000;
const removals = 64;

function summary(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const percentile = (q) => Number(sorted[Math.ceil(sorted.length * q) - 1].toFixed(2));
  return { median: percentile(0.5), p95: percentile(0.95), max: percentile(1) };
}

function result(filePath, count, draft = 0) {
  return ResultsModel.Result.create({
    filePath,
    matches: Array.from({ length: count }, (_, row) => ({
      lineText: `hit ${row} in draft ${draft}`,
      matchText: "hit",
      range: [
        [row, 0],
        [row, 3],
      ],
    })),
  });
}

// From lumine/ run node script/test-renderer.js ../search-panel/benchmark/project.test.js.
// Track the selected match separately from the reader's scrolled location.
it(
  "reports project refresh and removal batches through the first correct layout",
  { timeout: 60000 },
  async (t) => {
    etch.setScheduler(lumine.views);
    const sheet = lumine.themes.requireStylesheet(require.resolve("../styles/search-panel.css"));
    const model = new ResultsModel(
      new FindOptions({ leadingContextLineCount: 0, trailingContextLineCount: 0 }),
    );
    const view = new ResultsView({ model });
    const host = document.createElement("div");
    host.className = "preview-pane";
    host.style.cssText = "position:fixed;top:5px;left:5px;width:840px;height:480px;overflow:hidden";
    host.appendChild(view.element);
    globalThis.attachToDOM(host);
    t.after(async () => {
      await view.destroy();
      model.destroy();
      host.remove();
      sheet.dispose();
    });
    await view.invalidateItemHeights();
    const list = view.refs.listView;
    const port = list.element;
    assert.ok(port.clientHeight > 0 && view.matchRowHeight > 3);
    const path = (i) => `src/file-${i}.js`;
    for (let i = 0; i < files; i++) model.addResult(path(i), result(path(i), 5));
    await etch.update(view);
    await view.moveToBottom();
    const top = list.itemOffsets[6001] + 3;
    view.setScrollTop(top);
    const anchor = port.querySelector('.match-row[data-file-path="src/file-1000.js"]');
    assert.ok(anchor);
    // Prepare the inputs outside the timed interval to isolate projection from search.
    const drafts = Array.from({ length: 16 }, (_, i) => result(path(2000), 5000, i));
    const rebuild = t.mock.method(view, "rebuildDisplayedRows");
    const idle = [];
    let previous = await frame();
    for (let i = 0; i < 20; i++) {
      const now = await frame();
      idle.push(now - previous);
      previous = now;
    }
    const cadence = summary(idle).median;
    let last = files - 1;
    for (const operation of ["refresh", "remove"]) {
      const sync = [],
        layout = [],
        gaps = [];
      rebuild.mock.resetCalls();
      previous = await frame();
      for (let i = 0; i < samples; i++) {
        const start = performance.now();
        if (operation === "refresh") {
          for (const draft of drafts) model.setResult(draft.filePath, draft);
        } else {
          for (let k = 0; k < removals; k++) model.removeResult(path(last--));
        }
        sync.push(performance.now() - start);
        const paint = frame();
        await etch.update(view);
        assert.equal(view.selectedRow().group.data.filePath, path(last));
        assert.equal(view.selectedRow().data.lineNumber, 4);
        assert.ok(anchor.isConnected);
        assert.equal(port.scrollTop, top);
        assert.ok(anchor.getBoundingClientRect().height > 0);
        layout.push(performance.now() - start);
        const now = await paint;
        gaps.push(now - previous);
        previous = now;
      }
      console.log(
        "SEARCH_PROJECT=" +
          JSON.stringify({
            operation,
            files,
            samples,
            batch: operation === "refresh" ? drafts.length : removals,
            rebuilds: rebuild.mock.callCount(),
            syncMs: summary(sync),
            layoutMs: summary(layout),
            cadenceMs: cadence,
            frameMs: summary(gaps),
            missed: gaps.reduce((sum, gap) => sum + Math.max(0, Math.round(gap / cadence) - 1), 0),
          }),
      );
    }
  },
);
