const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const FindOptions = require("../../lib/find-options");
const ResultsModel = require("../../lib/results-model");
const ResultsView = require("../../lib/results-view");

describe("Project search result platform gestures", () => {
  let model, view;
  beforeEach(() => {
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
    view = new ResultsView({ model });
    globalThis.attachToDOM(view.element);
  });
  afterEach(async () => {
    await view?.destroy();
    model?.destroy();
  });

  for (const platform of ["win32", "linux", "darwin"]) {
    it(`confirms Ctrl-click on Windows/Linux and preserves the macOS context gesture (${platform})`, (t) => {
      const confirm = t.mock.method(view, "confirmResult", () => {});
      const row = document.createElement("li");
      row.className = "list-item path-row";
      row.dataset.filePath = "example.txt";
      view.element.appendChild(row);
      const descriptor = Object.getOwnPropertyDescriptor(process, "platform");
      Object.defineProperty(process, "platform", { ...descriptor, value: platform });
      try {
        const event = new MouseEvent("mousedown", {
          button: 0,
          ctrlKey: true,
          detail: 1,
          bubbles: true,
          cancelable: true,
        });
        row.dispatchEvent(event);
        assert.equal(confirm.mock.callCount(), platform === "darwin" ? 0 : 1);
        assert.equal(event.defaultPrevented, platform !== "darwin");
      } finally {
        Object.defineProperty(process, "platform", descriptor);
      }
    });
  }
});
