const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Project results measurement across windows", () => {
  let model, view;

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    const FindOptions = require("../../lib/find-options");
    const ResultsModel = require("../../lib/results-model");
    const ResultsView = require("../../lib/results-view");
    model = new ResultsModel(new FindOptions());
    view = new ResultsView({ model });
    await lumine.workspace.open({ element: view.element, getTitle: () => "Search results" });
  });

  afterEach(async () => {
    await view?.destroy();
    model?.destroy();
    await lumine.workspace.discardEditorWindows();
  });

  for (const component of ["results", "list"]) {
    it(`rebinds the ${component} observer on detachment and reattachment`, async (t) => {
      const measured = component === "results" ? view : view.refs.listView;
      const original = measured.resizeObserver;
      const releaseOriginal = t.mock.method(original, "disconnect");
      const item = lumine.workspace.getActivePaneItem();
      const extra = await lumine.workspace.openEditorWindow({ show: false });
      await lumine.workspace.movePaneItem(item, {
        targetPane: extra.getEditorContainer().getActivePane(),
      });
      assert.ok(releaseOriginal.mock.callCount() > 0);
      assert.equal(measured.resizeObserver instanceof extra.getDOMWindow().ResizeObserver, true);
      const releaseDetached = t.mock.method(measured.resizeObserver, "disconnect");
      await lumine.workspace.attachWindow(extra);
      assert.ok(releaseDetached.mock.callCount() > 0);
      assert.equal(measured.resizeObserver instanceof window.ResizeObserver, true);
    });
  }
});
