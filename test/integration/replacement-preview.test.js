const { it } = require("node:test");
const assert = require("node:assert/strict");

async function preview(t, provider) {
  const etch = require("@lumine-code/etch");
  const ResultsModel = require("../../lib/results-model");
  const ResultsView = require("../../lib/results-view");
  const FindOptions = require("../../lib/find-options");
  etch.setScheduler(lumine.views);
  const options = new FindOptions({ leadingContextLineCount: 1, trailingContextLineCount: 1 });
  const model = new ResultsModel(options, {});
  const view = new ResultsView({ model });
  t.after(async () => {
    await view.destroy();
    model.destroy();
  });
  const list = view.refs.listView;
  view.element.style.cssText = "width:640px;height:176px";
  globalThis.attachToDOM(view.element);
  await view.invalidateItemHeights();
  assert.ok(list.element.clientHeight > 0);

  const lineText = "find abc ".repeat(64);
  const matches = Array.from({ length: 64 }, (_, i) => ({
    range: [
      [1, i * 9],
      [1, i * 9 + 4],
    ],
    matchText: "find",
    lineText,
    leadingContextLines: ["before"],
    trailingContextLines: ["after"],
  }));
  const source = { filePath: "one.txt", matches, ...provider };
  model.addResult(source.filePath, ResultsModel.Result.create(source));
  await etch.update(view);
  const row = list.element.querySelector(".match-row .preview");
  assert.equal(list.element.querySelectorAll(".context-row").length, 2);
  assert.equal(row.textContent, lineText);
  const draft = (replacePattern) => {
    options.set({ replacePattern });
    etch.updateSync(view);
  };
  return { row, draft, list, source, lineText };
}

it("uses the provider's shared preview only for the current draft and result", async (t) => {
  const indexed = t.mock.fn((index, pattern) => pattern + index);
  const uniform = t.mock.fn(function (pattern) {
    if (this.invalid) return "";
    if (!pattern.includes("$")) return pattern.toUpperCase();
  });
  const { row, draft, list, source, lineText } = await preview(t, {
    previewReplacement: indexed,
    previewUniformReplacement: uniform,
  });
  const RowView = require("../../lib/result-row-view");
  const update = t.mock.method(RowView.prototype, "update");
  draft("next");
  assert.equal(indexed.mock.callCount(), 0);
  assert.equal(uniform.mock.callCount(), 1);
  assert.equal(update.mock.callCount(), 1);
  assert.equal(row.textContent, "findNEXT abc ".repeat(64));
  assert.ok(uniform.mock.calls[0].this === source, "Use the result as receiver");
  draft("$1");
  assert.equal(indexed.mock.callCount(), 64);
  assert.equal(
    row.textContent,
    Array.from({ length: 64 }, (_, i) => "find$1" + i + " abc ").join(""),
  );
  draft("again");
  assert.equal(row.textContent, "findAGAIN abc ".repeat(64));
  source.invalid = true;
  draft("later");
  list.restorePreviews();
  assert.equal(indexed.mock.callCount(), 64);
  assert.equal(row.textContent, lineText);
  assert.equal(row.querySelectorAll(".replacement").length, 0);
});

it("keeps every index-sensitive expansion when a provider has no uniform preview", async (t) => {
  const { row, draft, list } = await preview(t, {
    previewReplacement(index, pattern) {
      return index % 2 ? pattern + index : "";
    },
  });
  draft("same");
  const expected = Array.from({ length: 64 }, (_, i) =>
    i % 2 ? "findsame" + i + " abc " : "find abc ",
  ).join("");
  assert.equal(row.textContent, expected);
  list.restorePreviews();
  assert.equal(row.textContent, expected);
  assert.equal(row.querySelectorAll(".replacement").length, 32);
  assert.equal(row.querySelectorAll(".highlight-info").length, 32);
});
