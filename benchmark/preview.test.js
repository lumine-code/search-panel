const { it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const etch = require("@lumine-code/etch");
const FindOptions = require("../lib/find-options");
const ResultsModel = require("../lib/results-model");
const ResultsView = require("../lib/results-view");

const frame = () => new Promise(requestAnimationFrame);
function stats(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const at = (p) => +sorted[Math.ceil(p * sorted.length) - 1].toFixed(2);
  return { median: at(0.5), p95: at(0.95), max: at(1) };
}

// Use the editor's actual replacement provider, including per-hit captures.
// Measure a new draft every frame, then verify the same text at rest.
it("reports live replacement previews in a dense search", { timeout: 60000 }, async (t) => {
  etch.setScheduler(lumine.views);
  const directory = globalThis.createTempDirectory("preview-");
  fs.writeFileSync(path.join(directory, "rows.txt"), ("find abc ".repeat(64) + "\n").repeat(320));
  const original = lumine.project.getPaths();
  t.after(() => lumine.project.setPaths(original));
  lumine.project.setPaths([directory]);
  let source;
  await lumine.workspace.scan(/f(ind)/g, { prepareReplacement: true }, (result) => {
    if (result) source = result;
  });
  assert.equal(source.matches.length, 320 * 64);
  let expansions = 0;
  source.previewReplacement = new Proxy(source.previewReplacement, {
    apply(fn, receiver, args) {
      expansions++;
      return Reflect.apply(fn, receiver, args);
    },
  });
  let uniformChecks = 0;
  if (source.previewUniformReplacement) {
    const uniform = source.previewUniformReplacement;
    source.previewUniformReplacement = function (text) {
      uniformChecks++;
      return uniform.call(this, text);
    };
  }
  const sheet = lumine.themes.requireStylesheet(require.resolve("../styles/search-panel.css"));
  const host = document.createElement("div");
  host.className = "preview-pane";
  host.style.cssText = "position:fixed;left:8px;top:8px;width:840px;height:480px;overflow:hidden";
  const options = new FindOptions();
  const model = new ResultsModel(options, {});
  const view = new ResultsView({ model });
  host.appendChild(view.element);
  globalThis.attachToDOM(host);
  const list = view.refs.listView;
  const port = list.element;
  try {
    await view.invalidateItemHeights();
    model.addResult(source.filePath, ResultsModel.Result.create(source));
    await view.selectRow(155);
    const idle = [];
    let previous = await frame();
    for (let i = 0; i < 12; i++) {
      const now = await frame();
      idle.push(now - previous);
      previous = now;
    }
    const cadence = stats(idle).median;
    const top = port.scrollTop;
    assert.ok(top > 0 && port.clientHeight > 0);
    for (const [draft, expected] of [
      ["draft", "draft"],
      ["$1", "ind"],
    ]) {
      const costs = [],
        gaps = [];
      expansions = uniformChecks = 0;
      previous = await frame();
      for (let i = 10; i < 34; i++) {
        const start = performance.now();
        options.set({ replacePattern: draft + i });
        etch.updateSync(view);
        port.getBoundingClientRect();
        costs.push(performance.now() - start);
        assert.equal(port.querySelector(".selected .replacement").textContent, expected + i);
        const now = await frame();
        gaps.push(now - previous);
        previous = now;
      }
      const callsDuringInput = expansions;
      const uniformDuringInput = uniformChecks;
      const width = port.scrollWidth;
      const preview = port.querySelector(".selected .preview");
      const text = preview.textContent;
      await globalThis.conditionPromise(() => list.restoreTimer == null, "preview to settle");
      assert.equal(port.scrollTop, top);
      assert.equal(preview.textContent, text);
      assert.equal(preview.querySelectorAll(".replacement").length, 64);
      console.log(
        "SEARCH_PREVIEW=" +
          JSON.stringify({
            draft,
            cadence,
            callsDuringInput,
            callsAtRest: expansions - callsDuringInput,
            uniformDuringInput,
            uniformAtRest: uniformChecks - uniformDuringInput,
            widthChange: port.scrollWidth - width,
            layoutMs: stats(costs),
            frameMs: stats(gaps),
            missed: gaps.reduce((sum, gap) => sum + Math.max(0, Math.round(gap / cadence) - 1), 0),
          }),
      );
    }
  } finally {
    await view.destroy();
    model.destroy();
    host.remove();
    sheet.dispose();
  }
});
