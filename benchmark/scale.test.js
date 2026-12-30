const { it } = require("node:test");
const assert = require("node:assert/strict");
const etch = require("@lumine-code/etch");
const FindOptions = require("../lib/find-options");
const ResultsModel = require("../lib/results-model");
const ResultsView = require("../lib/results-view");

const frame = () => new Promise(requestAnimationFrame);
const perFile = 100;
const pathFor = (i) => "src/file-" + i + ".js";
function sample(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const at = (p) => +sorted[Math.ceil(p * sorted.length) - 1].toFixed(2);
  return { median: at(0.5), p95: at(0.95), max: at(1) };
}

function result(filePath, revision) {
  return ResultsModel.Result.create({
    filePath,
    matches: Array.from({ length: perFile }, (_, row) => ({
      matchText: "hit",
      lineText: "hit " + row + " revision " + revision,
      range: [
        [row, 0],
        [row, 3],
      ],
    })),
  });
}

it(
  "reports project refresh and navigation with 100,000 and 500,000 matches",
  { timeout: 120000 },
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
      model.clearSearchState();
      await etch.update(view);
      await view.destroy();
      model.destroy();
      host.remove();
      sheet.dispose();
    });
    await view.invalidateItemHeights();
    const list = view.refs.listView;
    assert.ok(list.element.clientHeight > 0 && view.matchRowHeight > 3);
    const idle = [];
    let prev = await frame();
    for (let i = 0; i < 16; i++) {
      const stamp = await frame();
      idle.push(stamp - prev);
      prev = stamp;
    }
    const cadence = sample(idle).median;
    let files = 0;
    for (const count of [100000, 500000]) {
      const append = [];
      while (files < count / perFile) {
        const start = performance.now();
        for (let j = 0; j < 50; j++) {
          const path = pathFor(files++);
          model.addResult(path, result(path, 0));
        }
        await etch.update(view);
        append.push(performance.now() - start);
        await frame();
      }
      assert.equal(model.matchCount, count);
      await view.moveToBottom();
      const selected = pathFor(files - 1);
      assert.equal(view.selectedRow().group.data.filePath, selected);
      const middle = files / 2;
      const top = list.itemOffsets[middle * (perFile + 1) + 1] + 3;
      const drafts = Array.from({ length: 12 }, (_, i) => result(pathFor(1), i + 1));
      for (const action of ["refresh", "jump"]) {
        view.setScrollTop(top);
        const anchor = list.element.querySelector(
          '.match-row[data-file-path="' + pathFor(middle) + '"]',
        );
        assert.ok(anchor);
        const times = [],
          projection = [],
          gaps = [];
        let rebuilds = 0;
        prev = await frame();
        let frameId;
        const tick = (stamp) => {
          gaps.push(stamp - prev);
          prev = stamp;
          frameId = requestAnimationFrame(tick);
        };
        frameId = requestAnimationFrame(tick);
        try {
          for (let i = 0; i < drafts.length; i++) {
            const offsets = list.itemOffsets;
            const start = performance.now();
            if (action === "refresh") {
              model.setResult(pathFor(1), drafts[i]);
              // A navigation command can read the projected rows before paint.
              const row = view.selectedRow();
              projection.push(performance.now() - start);
              assert.equal(row.group.data.filePath, selected);
              await etch.update(view);
              assert.ok(anchor.isConnected);
              assert.equal(list.element.scrollTop, top);
              assert.equal(view.selectedRow().group.data.filePath, selected);
            } else {
              if (i % 2) await view.moveToBottom();
              else await view.moveToTop();
              const target = i % 2 ? selected : pathFor(0);
              assert.equal(view.selectedRow().group.data.filePath, target);
              assert.ok(
                list.element.querySelector(
                  i % 2
                    ? '.match-row.selected[data-file-path="' + target + '"]'
                    : '.selected .path-row[data-file-path="' + target + '"]',
                ),
              );
            }
            assert.ok(list.element.clientHeight > 0);
            times.push(performance.now() - start);
            if (offsets !== list.itemOffsets) rebuilds++;
            await frame();
          }
        } finally {
          cancelAnimationFrame(frameId);
        }
        console.log(
          "SEARCH_SCALE=" +
            JSON.stringify({
              count,
              action,
              appendMs: sample(append),
              projectionMs: projection.length ? sample(projection) : undefined,
              layoutMs: sample(times),
              frameMs: sample(gaps),
              rebuilds,
              cadence,
              mounted: list.element.querySelectorAll(".list-item").length,
              missed: gaps.reduce((s, g) => s + Math.max(0, Math.round(g / cadence) - 1), 0),
            }),
        );
      }
    }
  },
);
