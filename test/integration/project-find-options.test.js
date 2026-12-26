const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const FindOptions = require("../../lib/find-options");
const ProjectFindView = require("../../lib/project-find-view");

describe("project find options", () => {
  it("applies Whole Word to an entire regular-expression alternative", () => {
    const options = new FindOptions();
    options.set({
      findPattern: "cat|dog",
      useRegex: true,
      caseSensitive: true,
      wholeWord: true,
    });
    const regex = options.getFindPatternRegex();

    assert.deepEqual("cat dog".match(regex), ["cat", "dog"]);
    assert.equal("catapult hotdog".match(regex), null);
  });

  it("reruns an active search when PCRE2 is toggled", (t) => {
    lumine.config.set("search-panel.enablePCRE2", false);
    const view = {
      updateEngineOptionButtons: t.mock.fn(),
      search: t.mock.fn(
        ((value) => () => {
          return value;
        })(Promise.resolve()),
      ),
    };

    ProjectFindView.prototype.togglePCRE2Option.call(view);

    assert.equal(lumine.config.get("search-panel.enablePCRE2"), true);
    assert.ok(view.updateEngineOptionButtons.mock.callCount() > 0);
    assert.ok(
      ((calls, expected) => calls.some((call) => isDeepStrictEqual(call.arguments, expected)))(
        view.search.mock.calls,
        [{ onlyRunIfActive: true }],
      ),
    );
  });

  it("uses the visible path field for projectSearch when the path argument is omitted", async (t) => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    const main = (await lumine.packages.activatePackage("search-panel")).mainModule;
    try {
      main.createProjectFindView();
      const view = main.projectFindView;
      const control = main.provideSearchControl();
      const draft = "src/**,!src/vendor/**";
      t.mock.method(view, "showResultPane", async () => {});
      const search = t.mock.method(view.model, "search", async () => {});
      view.setDirectories([process.cwd()]);
      const folder = view.pathsEditor.getText();

      await control.projectSearch("omitted path");
      assert.deepEqual(search.mock.calls.at(-1).arguments.slice(0, 2), ["omitted path", folder]);

      await control.projectSearch("manual path", draft);
      assert.equal(view.pathsEditor.getText(), draft);
      assert.deepEqual(search.mock.calls.at(-1).arguments.slice(0, 2), ["manual path", draft]);

      await control.projectSearch("empty path", "");
      assert.equal(view.pathsEditor.getText(), "");
      assert.deepEqual(search.mock.calls.at(-1).arguments.slice(0, 2), ["empty path", ""]);
    } finally {
      await lumine.packages.deactivatePackage("search-panel");
    }
  });
});
