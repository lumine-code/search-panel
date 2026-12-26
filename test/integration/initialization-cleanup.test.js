const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Search recovery bootstrap", () => {
  let pack, deactivate;

  beforeEach(async (t) => {
    if (lumine.packages.isPackageLoaded("search-panel"))
      await lumine.packages.unloadPackage("search-panel", { serialize: false });
    pack = lumine.packages.loadPackage("search-panel");
    pack.requireMainModule();
    pack.initializeForExternalUse("workspace restoration");
    deactivate = t.mock.method(pack.mainModule, "deactivate");
    assert.equal(pack.mainInitialized, true);
    assert.equal(pack.mainActivated, false);
  });

  afterEach(async () => {
    if (lumine.packages.isPackageLoaded("search-panel"))
      await lumine.packages.unloadPackage("search-panel", { serialize: false });
  });

  it("deactivates before activation", async () => {
    await assert.doesNotReject(pack.deactivate());
    assert.equal(deactivate.mock.callCount(), 1);
    assert.equal(pack.mainInitialized, false);
  });

  it("unloads before activation", async () => {
    await assert.doesNotReject(lumine.packages.unloadPackage("search-panel", { serialize: false }));
    assert.equal(deactivate.mock.callCount(), 1);
    assert.equal(lumine.packages.isPackageLoaded("search-panel"), false);
  });
});
