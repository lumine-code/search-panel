const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { Disposable } = require("lumine");
describe("Search Panel independent autocomplete providers", () => {
  let main, leases;
  beforeEach(async (t) => {
    for (const method of ["openPath", "openExternal", "openApplication", "showItemInFolder"])
      t.mock.method(lumine.shell, method, async () => {});
    t.mock.method(lumine.application, "openWindow", async () => {});
    globalThis.attachToDOM(lumine.views.getView(lumine.workspace));
    lumine.config.set("search-panel.autocompleteSearches", true);
    main = (await lumine.packages.activatePackage("search-panel")).mainModule;
    lumine.commands.dispatch(lumine.views.getView(lumine.workspace), "search-panel:show");
    leases = [];
  });
  afterEach(async () => {
    for (const lease of leases) lease.dispose();
    await lumine.packages.deactivatePackage("search-panel");
  });
  it("keeps ordinary single-provider configuration changes working", (t) => {
    const api = t.mock.fn(() => new Disposable());
    leases.push(lumine.packages.serviceHub.provide("autocomplete.watch-editor", "1.0.0", api));
    lumine.config.set("search-panel.autocompleteSearches", false);
    api.mock.resetCalls();
    lumine.config.set("search-panel.autocompleteSearches", true);
    assert.deepEqual(
      api.mock.calls.map((call) => call.arguments),
      [[main.findView.findEditor, ["default"]]],
    );
  });
  for (const withdrawal of ["older", "newer", "none"]) {
    it(`retains the query registration after ${withdrawal} edge withdraws`, (t) => {
      const offer = () => {
        const dispose = t.mock.fn();
        const api = t.mock.fn(() => new Disposable(dispose));
        const lease = lumine.packages.serviceHub.provide("autocomplete.watch-editor", "1.0.0", api);
        leases.push(lease);
        return { api, dispose, lease };
      };
      const older = offer(),
        newer = offer();
      if (withdrawal !== "none") (withdrawal === "older" ? older : newer).lease.dispose();
      const expected = withdrawal === "newer" ? older : newer;
      // A real configuration change must reconnect the currently available facade.
      lumine.config.set("search-panel.autocompleteSearches", false);
      expected.api.mock.resetCalls();
      expected.dispose.mock.resetCalls();
      lumine.config.set("search-panel.autocompleteSearches", true);
      assert.deepEqual(
        expected.api.mock.calls.map((call) => call.arguments),
        [[main.findView.findEditor, ["default"]]],
      );
      assert.equal(expected.dispose.mock.callCount(), 0);
    });
  }
});
