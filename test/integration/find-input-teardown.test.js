const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Owned find input teardown", () => {
  let main, inputs;

  beforeEach(async (t) => {
    for (const method of ["openExternal", "openPath", "showItemInFolder", "openApplication"])
      t.mock.method(
        lumine.shell,
        method,
        ((value) => () => {
          return value;
        })(Promise.resolve()),
      );
    const openWindowResult = Promise.resolve();
    t.mock.method(lumine.application, "openWindow", () => openWindowResult);
    await lumine.packages.activatePackage("language-regex");
    main = (await lumine.packages.activatePackage("search-panel")).mainModule;
    main.createFindView();
    inputs = [main.findView.findEditor, main.findView.replaceEditor];
    assert.equal(
      inputs.every((editor) => !editor.isDestroyed()),
      true,
    );
  });

  afterEach(async () => {
    if (lumine.packages.isPackageActive("search-panel"))
      await lumine.packages.deactivatePackage("search-panel");
    if (lumine.packages.isPackageLoaded("search-panel"))
      await lumine.packages.unloadPackage("search-panel");
    for (const editor of inputs ?? []) if (!editor.isDestroyed()) editor.destroy();
    main = inputs = null;
  });

  it("destroys the real find and replace editor models during package deactivation", async () => {
    await lumine.packages.deactivatePackage("search-panel");
    assert.deepEqual(
      inputs.map((editor) => editor.isDestroyed()),
      [true, true],
    );
  });

  it("retires old find input models before constructing the next package generation", async () => {
    const oldInputs = inputs;
    await lumine.packages.deactivatePackage("search-panel");
    await lumine.packages.unloadPackage("search-panel");
    main = (await lumine.packages.activatePackage("search-panel")).mainModule;
    main.createFindView();
    inputs = [...oldInputs, main.findView.findEditor, main.findView.replaceEditor];
    assert.deepEqual(
      oldInputs.map((editor) => editor.isDestroyed()),
      [true, true],
    );
    assert.deepEqual(
      inputs.slice(2).map((editor) => editor.isDestroyed()),
      [false, false],
    );
  });
});
