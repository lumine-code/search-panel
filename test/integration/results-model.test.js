const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const FindOptions = require("../../lib/find-options");
const ResultsModel = require("../../lib/results-model");
const { Result } = ResultsModel;
const { ResultRowGroup } = require("../../lib/result-row");

describe("project search results", () => {
  describe("Result.create", () => {
    it("keeps a multiline match as one occurrence without a phantom final row", () => {
      const result = Result.create({
        filePath: "multi.txt",
        matches: [
          {
            range: [
              [4, 2],
              [6, 0],
            ],
            matchText: "pha\r\nbeta\r\n",
            lineText: "alpha\r\nbeta\r\n",
            leadingContextLines: ["before"],
            trailingContextLines: ["after"],
          },
        ],
      });

      assert.equal(result.matchCount, 1);
      assert.equal(result.matches.length, 2);
      assert.deepEqual(result.matches[0], {
        matchText: "pha",
        lineText: "alpha",
        lineTextOffset: 0,
        range: {
          start: { row: 4, column: 2 },
          end: { row: 4, column: 5 },
        },
        leadingContextLines: ["before"],
        trailingContextLines: [],
      });
      assert.deepEqual(result.matches[1], {
        matchText: "beta",
        lineText: "beta",
        lineTextOffset: 0,
        range: {
          start: { row: 5, column: 0 },
          end: { row: 5, column: 4 },
        },
        leadingContextLines: [],
        trailingContextLines: ["after"],
      });
    });

    it("retains empty matches and empty lines and supplies empty context arrays", () => {
      const result = Result.create({
        filePath: "empty.txt",
        matches: [
          {
            range: [
              [0, 0],
              [0, 0],
            ],
            matchText: "",
            lineText: "",
          },
        ],
      });

      assert.equal(result.matchCount, 1);
      assert.equal(result.matches.length, 1);
      assert.equal(result.matches[0].matchText, "");
      assert.equal(result.matches[0].lineText, "");
      assert.deepEqual(result.matches[0].leadingContextLines, []);
      assert.deepEqual(result.matches[0].trailingContextLines, []);
    });

    it("uses occurrence counts in the model and result header instead of display fragments", () => {
      const result = Result.create({
        filePath: "multi.txt",
        matches: [
          {
            range: [
              [0, 0],
              [1, 3],
            ],
            matchText: "one\ntwo",
            lineText: "one\ntwo",
          },
        ],
      });
      const findOptions = new FindOptions();
      const model = new ResultsModel(findOptions);

      model.addResult(result.filePath, result);
      const group = new ResultRowGroup(result, {
        leadingContextLineCount: 0,
        trailingContextLineCount: 0,
      });

      assert.equal(result.matches.length, 2);
      assert.equal(model.getMatchCount(), 1);
      assert.equal(group.data.matchCount, 1);
      model.destroy();
    });
  });

  describe("lifecycle", () => {
    it("passes the default ignored-name and VCS policies to workspace scan", async (t) => {
      const findOptions = new FindOptions();
      const model = new ResultsModel(findOptions);
      const scanPromise = Promise.resolve();
      scanPromise.cancel = t.mock.fn();
      const scanResult = scanPromise;
      const scan = t.mock.method(lumine.workspace, "scan", () => scanResult);
      const originalIgnoredNames = lumine.config.get("search-panel.ignoredNames");
      lumine.config.set("search-panel.ignoredNames", ["generated"]);

      try {
        await model.search("needle", "", "");

        assert.partialDeepStrictEqual(scan.mock.calls.at(-1).arguments[1], {
          ignoredNames: ["generated"],
          useCoreIgnoredNames: true,
          excludeVcsIgnoredPaths: findOptions.excludeVcsIgnoredPaths,
        });
      } finally {
        if (originalIgnoredNames === undefined) {
          lumine.config.unset("search-panel.ignoredNames");
        } else {
          lumine.config.set("search-panel.ignoredNames", originalIgnoredNames);
        }
        model.destroy();
      }
    });

    it("disables both ignored-name lists independently of VCS ignores", async (t) => {
      const findOptions = new FindOptions();
      findOptions.set({ useCoreIgnoredNames: false, excludeVcsIgnoredPaths: true });
      const model = new ResultsModel(findOptions);
      const scanPromise = Promise.resolve();
      scanPromise.cancel = t.mock.fn();
      const scanResult2 = scanPromise;
      const scan = t.mock.method(lumine.workspace, "scan", () => scanResult2);

      await model.search("needle", "", "");

      assert.partialDeepStrictEqual(scan.mock.calls.at(-1).arguments[1], {
        ignoredNames: [],
        useCoreIgnoredNames: false,
        excludeVcsIgnoredPaths: true,
      });
      model.destroy();
    });

    it("cancels an in-progress search without emitting after destruction", async (t) => {
      const findOptions = new FindOptions();
      findOptions.set({ findPattern: "needle" });
      const model = new ResultsModel(findOptions);
      let resolveSearch;
      const scanPromise = new Promise((resolve) => {
        resolveSearch = resolve;
      });
      scanPromise.cancel = t.mock.fn(() => {
        resolveSearch("cancelled");
      });
      const scanResult3 = scanPromise;
      t.mock.method(lumine.workspace, "scan", () => scanResult3);
      const didCancel = t.mock.fn();
      const didFinish = t.mock.fn();
      model.onDidCancelSearching(didCancel);
      model.onDidFinishSearching(didFinish);

      const searchPromise = model.search("needle", "", "");
      model.destroy();
      await searchPromise;

      assert.equal(scanPromise.cancel.mock.callCount(), 1);
      assert.equal(didCancel.mock.callCount(), 0);
      assert.equal(didFinish.mock.callCount(), 0);

      model.destroy();
      assert.equal(scanPromise.cancel.mock.callCount(), 1);
    });
  });
});
