const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const etch = require("@lumine-code/etch");
const FindOptions = require("../../lib/find-options");
const ResultsModel = require("../../lib/results-model");
const ResultsView = require("../../lib/results-view");

describe("Project result open command activity", () => {
  let model, view, editor, confirm, openInNewTab, reveal;
  beforeEach((t) => {
    model = new ResultsModel(new FindOptions());
    model.results = {
      "example.txt": ResultsModel.Result.create({
        filePath: "example.txt",
        matches: [
          {
            range: [
              [0, 0],
              [0, 3],
            ],
            matchText: "one",
            lineText: "one",
          },
        ],
      }),
    };
    editor = lumine.workspace.buildTextEditor();
    editor.setText("one\nsecond");
    const openResult = editor;
    t.mock.method(lumine.workspace, "open", async () => openResult);
    confirm = t.mock.method(ResultsView.prototype, "confirmResult");
    openInNewTab = t.mock.method(ResultsView.prototype, "openInNewTab");
    view = new ResultsView({ model });
    globalThis.attachToDOM(view.element);
    view.selectedRowIndex = 1;
    reveal = t.mock.method(lumine.scrollbars, "reveal", () => {});
  });
  afterEach(async () => {
    await view?.destroy();
    model?.destroy();
    editor?.destroy();
  });

  for (const command of ["core:confirm", "search-panel:open-in-new-tab"]) {
    it(`signals ${command} for a visible match before opening without moving its scrollport`, async () => {
      const port = view.refs.listView.element;
      const before = port.scrollTop;
      lumine.commands.dispatch(view.element, command);
      assert.deepEqual(
        reveal.mock.calls.map((call) => call.arguments),
        [[port]],
      );
      assert.equal(port.scrollTop, before);
      await (command === "core:confirm" ? confirm : openInNewTab).mock.calls.at(-1).result;
      assert.ok(lumine.workspace.open.mock.callCount() > 0);
      assert.equal(editor.getSelectedText(), "one");
    });
  }

  for (const collapsed of [false, true]) {
    it(`signals a group confirmation once when ${collapsed ? "expanding" : "collapsing"} the group`, async () => {
      view.selectedRowIndex = 0;
      if (collapsed) {
        await view.collapseResult();
        reveal.mock.resetCalls();
      }
      lumine.commands.dispatch(view.element, "core:confirm");
      await confirm.mock.calls.at(-1).result;
      assert.deepEqual(
        reveal.mock.calls.map((call) => call.arguments),
        [[view.refs.listView.element]],
      );
      assert.equal(view.selectedRow().group.data.isCollapsed, !collapsed);
      assert.equal(lumine.workspace.open.mock.callCount(), 0);
    });
  }

  it("leaves empty commands, copying, typing and rerendering without navigation activity", async (t) => {
    view.selectedRowIndex = -1;
    lumine.commands.dispatch(view.element, "core:confirm");
    lumine.commands.dispatch(view.element, "search-panel:open-in-new-tab");
    await confirm.mock.calls.at(-1).result;
    view.selectedRowIndex = 1;
    t.mock.method(lumine.clipboard, "write", () => {});
    lumine.commands.dispatch(view.element, "core:copy");
    view.element.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
    await etch.update(view);
    assert.equal(reveal.mock.callCount(), 0);
  });
});
