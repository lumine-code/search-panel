const { it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const frame = () => new Promise(requestAnimationFrame);
function stats(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const at = (p) => +sorted[Math.ceil(p * sorted.length) - 1].toFixed(2);
  return { median: at(0.5), p95: at(0.95), max: at(1) };
}

// The dot in ne. consumes one character, so the two modes have identical
// match widths. Each edit changes that width while every line remains a hit.
it(
  "reports live find through the current counter and highlighted rows",
  { timeout: 60000 },
  async (t) => {
    const workspace = lumine.workspace.getElement();
    workspace.style.cssText = "position:fixed;left:0;top:0;width:960px;height:640px";
    globalThis.attachToDOM(workspace);
    const editor = await lumine.workspace.open();
    editor.setSoftWrapped(false);
    const pkg = await lumine.packages.activatePackage("search-panel");
    assert.equal(fs.realpathSync(pkg.path), fs.realpathSync(path.resolve(__dirname, "..")));
    t.after(() => lumine.packages.deactivatePackage("search-panel"));
    lumine.config.set("search-panel.liveSearchMinimumCharacters", 3);
    lumine.config.set("search-panel.scrollToResultOnLiveSearch", false);
    const control = pkg.mainModule.provideSearchControl();
    control.showFind();
    const { findView, findModel } = pkg.mainModule;
    const field = findView.findEditor;
    const { resultCounter } = findView.refs;
    const port = editor.getElement();
    // Count creations without retaining the retired markers in mock records.
    let created = 0;
    const createMarker = findModel.createMarker;
    findModel.createMarker = function (range) {
      created++;
      return createMarker.call(this, range);
    };
    t.after(() => delete findModel.createMarker);
    const idle = [];
    let previous = await frame();
    for (let i = 0; i < 16; i++) {
      const now = await frame();
      idle.push(now - previous);
      previous = now;
    }
    const cadence = stats(idle).median;
    assert.ok(port.clientHeight > 0 && field.element.hasFocus());
    for (const [rows, useRegex, top = 0] of [
      [120, false],
      [1500, false],
      [30000, false],
      [1500, true],
      [30000, true],
      [30000, true, 24000],
    ]) {
      await control.search("");
      editor.setText("needlework\n".repeat(rows));
      editor.setCursorBufferPosition([0, 0]);
      editor.getBuffer().emitDidStopChangingEvent();
      editor.setScrollTopRow(top);
      await frame();
      const seed = useRegex ? "ne." : "nee";
      await control.search(seed, { useRegex, wholeWord: false, caseSensitive: true });
      field.setCursorBufferPosition([0, seed.length]);
      await frame();
      await frame();
      // Measure glyph advances before timing. A stale highlight also has a
      // positive width and must not count as a successful update.
      const x = (column) => port.pixelPositionForScreenPosition([top, column]).left;
      const left = x(0);
      const widths = Array.from({ length: 7 }, (_, column) => x(column) - left);
      const region = () => port.querySelector(".find-result .region");
      const matchesWidth = (width, length) => Math.abs(width - widths[length]) < 1;
      await globalThis.waitForFrames(
        () =>
          resultCounter.textContent === rows + " found" &&
          matchesWidth(region()?.getBoundingClientRect().width, seed.length),
        { description: "initial highlight for " + seed },
      );
      const [first, last] = editor.getVisibleRowRange();
      assert.ok(first <= top && top <= last, "the requested row is visible");
      created = 0;
      let blank = 0,
        neutral = 0,
        falseNegative = 0;
      const intervals = [],
        costs = [],
        highlights = [],
        counts = [];
      previous = await frame();
      for (const key of ["d", "l", "e", "", "", ""]) {
        const start = performance.now();
        if (key) field.insertText(key);
        else field.backspace();
        const draft = field.getText();
        let highlightReady = false,
          countReady = false;
        while (!t.signal.aborted) {
          const now = await frame();
          intervals.push(now - previous);
          previous = now;
          const painted = region();
          const width = Number.parseFloat(painted?.style.width);
          if (!(width > 0)) blank++;
          if (!resultCounter.textContent) neutral++;
          if (findView.element.classList.contains("has-no-results")) falseNegative++;
          if (findModel.getFindOptions().findPattern !== draft) continue;
          const counted =
            !findModel.pending &&
            findModel.getResultCount() === rows &&
            resultCounter.textContent === rows + " found";
          if (counted && !countReady) {
            counts.push(performance.now() - start);
            countReady = true;
          }
          const highlighted =
            matchesWidth(width, draft.length) &&
            findModel.markers[0]?.getBufferRange().end.column === draft.length &&
            matchesWidth(painted.getBoundingClientRect().width, draft.length);
          if (highlighted && !highlightReady) {
            highlights.push(performance.now() - start);
            highlightReady = true;
          }
          if (counted && highlighted) break;
        }
        t.signal.throwIfAborted();
        costs.push(performance.now() - start);
      }
      assert.equal(field.getText(), seed);
      assert.ok(field.element.hasFocus());
      console.log(
        "SEARCH_LIVE=" +
          JSON.stringify({
            rows,
            useRegex,
            top,
            cadence,
            focus: document.hasFocus(),
            viewport: [port.clientWidth, port.clientHeight],
            inputMs: stats(costs),
            extendMs: stats(costs.slice(0, 3)),
            backspaceMs: stats(costs.slice(3)),
            highlightMs: stats(highlights),
            countMs: stats(counts),
            frameMs: stats(intervals),
            created,
            blank,
            neutral,
            falseNegative,
            missed: intervals.reduce((n, gap) => n + Math.max(0, Math.round(gap / cadence) - 1), 0),
          }),
      );
    }
  },
);
