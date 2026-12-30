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

// Each edit changes match width, but every line remains a hit. Count frames
// without a current counter or highlights separately from missed callbacks.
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
    const idle = [];
    let previous = await frame();
    for (let i = 0; i < 16; i++) {
      const now = await frame();
      idle.push(now - previous);
      previous = now;
    }
    const cadence = stats(idle).median;
    assert.ok(port.clientHeight > 0 && field.element.hasFocus());
    for (const rows of [120, 1500, 30000]) {
      await control.search("");
      editor.setText("needlework\n".repeat(rows));
      editor.setCursorBufferPosition([0, 0]);
      editor.getBuffer().emitDidStopChangingEvent();
      await control.search("nee", { useRegex: false, wholeWord: false, caseSensitive: true });
      field.setCursorBufferPosition([0, 3]);
      await frame();
      await frame();
      let blank = 0,
        neutral = 0;
      const intervals = [],
        costs = [];
      previous = await frame();
      for (const key of ["d", "l", "e", "", "", ""]) {
        const start = performance.now();
        if (key) field.insertText(key);
        else field.backspace();
        const draft = field.getText();
        for (;;) {
          const now = await frame();
          intervals.push(now - previous);
          previous = now;
          const painted = port.querySelector(".find-result .region");
          if (!painted) blank++;
          if (!resultCounter.textContent) neutral++;
          if (
            findModel.getFindOptions().findPattern === draft &&
            resultCounter.textContent === rows + " found" &&
            findModel.markers[0]?.getBufferRange().end.column === draft.length &&
            painted?.getBoundingClientRect().width > 0
          )
            break;
          assert.ok(performance.now() - start < 3000, "Live results for " + draft);
        }
        costs.push(performance.now() - start);
      }
      console.log(
        "SEARCH_LIVE=" +
          JSON.stringify({
            rows,
            cadence,
            focus: document.hasFocus(),
            viewport: [port.clientWidth, port.clientHeight],
            inputMs: stats(costs),
            frameMs: stats(intervals),
            blank,
            neutral,
            missed: intervals.reduce((n, gap) => n + Math.max(0, Math.round(gap / cadence) - 1), 0),
          }),
      );
    }
  },
);
