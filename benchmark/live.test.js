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

it(
  "reports tab returns and scroll reversals with Find visible and hidden",
  { timeout: 60000 },
  async (t) => {
    const workspace = lumine.workspace.getElement();
    workspace.style.cssText = "position:fixed;left:0;top:0;width:960px;height:640px";
    globalThis.attachToDOM(workspace);
    const first = await lumine.workspace.open();
    const pane = lumine.workspace.getActivePane();
    const second = lumine.workspace.buildTextEditor();
    pane.addItem(second);
    const editors = [first, second];
    for (const editor of editors) {
      editor.setSoftWrapped(false);
      editor.setText("needlework\n".repeat(3000));
      editor.setCursorBufferPosition([0, 0]);
      editor.getBuffer().emitDidStopChangingEvent();
    }
    const pkg = await lumine.packages.activatePackage("search-panel");
    assert.equal(fs.realpathSync(pkg.path), fs.realpathSync(path.resolve(__dirname, "..")));
    t.after(() => lumine.packages.deactivatePackage("search-panel"));
    lumine.config.set("search-panel.cleanOnHide", false);
    lumine.config.set("search-panel.scrollToResultOnLiveSearch", false);
    const control = pkg.mainModule.provideSearchControl();
    control.showFind();
    const model = pkg.mainModule.findModel;
    const create = model.createMarker;
    let created = 0,
      scans = 0;
    model.createMarker = function (range) {
      created++;
      return create.call(this, range);
    };
    t.after(() => delete model.createMarker);
    for (const editor of editors) {
      const buffer = editor.getBuffer();
      const search = buffer.createSearch;
      buffer.createSearch = function (...args) {
        scans++;
        return search.apply(this, args);
      };
      t.after(() => delete buffer.createSearch);
    }
    await frame();
    for (const rows of [0, 1500, 3000]) {
      await control.search("");
      for (const editor of editors) {
        editor.setText("needlework\n".repeat(rows || 1500));
        editor.getBuffer().emitDidStopChangingEvent();
      }
      for (const visible of [true, false]) {
        if (visible) control.showFind();
        else control.hideFind();
        await control.search(rows ? "needle" : "", {
          useRegex: false,
          caseSensitive: true,
          wholeWord: false,
          inCurrentSelection: false,
        });
        await frame();
        await frame();
        for (const action of ["tabs", "scroll"]) {
          const times = [],
            gaps = [];
          let incomplete = 0;
          created = scans = 0;
          let prev = await frame();
          for (const [i, row] of [15, 40, 65, 90, 120, 150, 120, 90, 65, 40, 15, 0].entries()) {
            const editor = action === "tabs" ? editors[1 - (i % 2)] : first;
            const start = performance.now();
            if (action === "tabs") pane.activateItem(editor);
            else editor.setScrollTopRow(row);
            for (let attempt = 0; ; attempt++) {
              const stamp = await frame();
              gaps.push(stamp - prev);
              prev = stamp;
              const [top, bottom] = editor.getVisibleRowRange();
              const correct =
                model.getEditor() === editor &&
                editor.getElement().clientHeight > 0 &&
                (action === "tabs" || (top <= row && bottom >= row)) &&
                !model.pending &&
                model.getResultCount() === rows &&
                (!rows ||
                  !visible ||
                  (model.markers.some((m) => m.getStartBufferPosition().row === top) &&
                    editor.getElement().querySelector(".find-result .region")));
              if (correct) break;
              if (attempt === 0) incomplete++;
              assert.ok(performance.now() - start < 3000, "waiting for " + action + " at " + row);
            }
            times.push(performance.now() - start);
          }
          console.log(
            "SEARCH_SWITCH=" +
              JSON.stringify({
                rows,
                visible,
                action,
                scans,
                created,
                incomplete,
                readyMs: stats(times),
                frameMs: stats(gaps),
              }),
          );
        }
      }
    }
  },
);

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
