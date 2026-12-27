const { it } = require("node:test");
const assert = require("node:assert/strict");
const ListView = require("../lib/list-view");
const ResultRowView = require("../lib/result-row-view");
const { MatchRow } = require("../lib/result-row");

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
const percentile = (values, fraction) =>
  values.toSorted((a, b) => a - b)[Math.ceil(values.length * fraction) - 1];

// Keep line length and viewport fixed while varying highlight density.
// Measure synchronous layout separately from the browser's frame intervals.
for (const [density, step] of [
  [1, 480],
  [16, 480],
  [32, 480],
  [64, 120],
  [64, 480],
]) {
  const name = "reports " + step + "px steps with " + density + " hits per line";
  it(name, { timeout: 30000 }, async () => {
    const stylesheet = lumine.themes.requireStylesheet(
      require.resolve("../styles/search-panel.css"),
    );
    const host = document.createElement("div");
    host.className = "preview-pane";
    host.style.cssText = "position:fixed;top:5px;left:5px;width:840px;height:480px;overflow:hidden";
    const wrap = document.createElement("div");
    wrap.className = "results-view focusable-panel";
    host.appendChild(wrap);
    globalThis.attachToDOM(host);
    const count = 2400;
    const group = {
      data: { filePath: "src/example.js", matchCount: count * density, isCollapsed: false },
    };
    const items = Array.from({ length: count }, (_, row) => {
      const unit = "symbol = " + String(row).padStart(5, "0") + "; ";
      const lineText = unit.repeat(64);
      const matches = Array.from({ length: density }, (_, index) => {
        const column = unit.length * index;
        return {
          lineTextOffset: 0,
          lineText,
          matchText: "symbol",
          range: { start: { row, column }, end: { row, column: column + 6 } },
        };
      });
      return new MatchRow(group, false, row, matches);
    });
    const view = new ListView({
      items,
      itemComponent: ResultRowView,
      presentItem: (row) => ({ row, isSelected: false, replacePattern: null }),
      heightForItem: () => 26,
      className: "list-tree has-collapsable-children",
    });
    wrap.appendChild(view.element);
    const port = view.element;
    const navigation = lumine.scrollbars.bindNavigation(wrap, {
      stepsOnly: true,
      viewport: port,
      wheel: true,
      onScroll: () => view.updateViewport(),
    });
    const observer = new MutationObserver((records) => {
      for (const change of records) added += change.addedNodes.length;
    });
    let added = 0;
    try {
      await frame();
      await frame();
      observer.observe(port, { childList: true, subtree: true });
      const costs = [],
        intervals = [];
      let previous = await frame();
      for (let i = 0; i < 60; i++) {
        const start = performance.now();
        port.scrollTop = (i < 40 ? i : 80 - i) * step;
        view.updateViewport();
        port.getBoundingClientRect();
        costs.push(performance.now() - start);
        const row = Math.floor((port.scrollTop + 210) / 26);
        const match = port.querySelector('[data-match-line-number="' + row + '"]');
        assert.ok(
          match.querySelector(".preview").textContent.includes(String(row).padStart(5, "0")),
        );
        const now = await frame();
        intervals.push(now - previous);
        previous = now;
      }
      observer.disconnect();
      const duringScroll = port.querySelectorAll("*").length;
      const scrollWidth = port.scrollWidth;
      const position = port.scrollTop;
      await globalThis.conditionPromise(
        () => view.restoreTimer == null,
        "preview highlights to settle",
      );
      assert.equal(port.scrollTop, position);
      assert.ok(Math.abs(port.scrollWidth - scrollWidth) <= 1);
      for (const row of port.querySelectorAll(".match-row"))
        assert.equal(row.querySelectorAll(".match").length, density);
      console.log(
        "SEARCH_SCROLL=" +
          JSON.stringify({
            density,
            step,
            added,
            duringScroll,
            widthChange: port.scrollWidth - scrollWidth,
            nodes: port.querySelectorAll("*").length,
            layoutP95: percentile(costs, 0.95),
            frameP95: percentile(intervals, 0.95),
            frameP99: percentile(intervals, 0.99),
            longestFrame: Math.max(...intervals),
            over20ms: intervals.filter((ms) => ms > 20).length,
          }),
      );
    } finally {
      observer.disconnect();
      navigation.dispose();
      await view.destroy();
      host.remove();
      stylesheet.dispose();
    }
  });
}
