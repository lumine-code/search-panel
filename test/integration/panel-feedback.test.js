const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");

describe("search panel feedback", () => {
  let workspace, main, control, find, project;

  beforeEach(async () => {
    workspace = lumine.workspace.getElement();
    globalThis.attachToDOM(workspace);
    const editor = await lumine.workspace.open();
    editor.setText("hit here and hit there");
    main = (await lumine.packages.activatePackage("search-panel")).mainModule;
    control = main.provideSearchControl();
    control.showProjectFind();
    control.showFind();
    find = main.findView;
    project = main.projectFindView;
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("search-panel");
  });

  it("keeps the input and option buttons still when the status outgrows its label", () => {
    const message = "A long search pattern with spaces ".repeat(100);
    for (const view of [find, project]) {
      if (view === project) control.showProjectFind();
      view.element.style.width = "640px";
      const { descriptionLabel, regexOptionButton } = view.refs;
      const geometry = () => [
        view.element.querySelector(".header").offsetHeight,
        view.findEditor.element.getBoundingClientRect().top,
        regexOptionButton.getBoundingClientRect().left,
      ];
      const before = geometry();
      assert.ok(before[0] > 0 && regexOptionButton.offsetWidth > 0);
      view.setInfoMessage(message);
      assert.deepEqual(geometry(), before);
      assert.ok(descriptionLabel.scrollWidth > descriptionLabel.clientWidth);
      assert.equal(descriptionLabel.title, message);
    }
  });

  it("transfers focus directly between fields without hiding document highlights", (t) => {
    const focus = t.mock.method(workspace, "focus");
    const changes = new MutationObserver(() => {});
    t.after(() => changes.disconnect());
    changes.observe(workspace, { attributeFilter: ["data-find-visible"] });
    control.showProjectFind();
    assert.ok(project.findEditor.element.hasFocus());
    control.showReplace();
    assert.ok(find.replaceEditor.element.hasFocus());
    lumine.commands.dispatch(workspace, "search-panel:project-toggle");
    assert.ok(project.findEditor.element.hasFocus());
    lumine.commands.dispatch(workspace, "search-panel:toggle");
    assert.ok(find.findEditor.element.hasFocus());
    assert.equal(focus.mock.callCount(), 0);
    assert.equal(changes.takeRecords().length, 0);
    main.projectFindPanel.show();
    control.hideFind();
    assert.ok(workspace.hasAttribute("data-find-visible"));
    control.hideProjectFind();
    assert.ok(!workspace.hasAttribute("data-find-visible"));
  });

  it("does not restore document focus after a delayed navigation changes panels", async (t) => {
    await find.search("hit");
    const result = Promise.withResolvers();
    t.mock.method(find.target, "selectNext", () => result.promise);
    const navigation = find.findNext({ focusEditorAfter: true });
    control.showProjectFind();
    result.resolve({ found: true });
    await navigation;
    assert.ok(project.findEditor.element.hasFocus());
  });

  it("reselects an unchanged seed without blurring the input or rewriting its text", (t) => {
    const source = lumine.workspace.getActiveTextEditor();
    source.setSelectedBufferRange([
      [0, 0],
      [0, 3],
    ]);
    for (const [command, editor] of [
      ["showProjectFind", project.findEditor],
      ["showReplace", find.replaceEditor],
      ["showFind", find.findEditor],
    ]) {
      control[command]();
      editor.setCursorBufferPosition([0, 1]);
      const input = editor.element.getInputElement();
      const blur = t.mock.fn();
      input.addEventListener("blur", blur);
      const write = t.mock.method(editor, "setText");
      try {
        control[command]();
        assert.ok(document.activeElement === input, "Keep focus in the search input");
        assert.equal(blur.mock.callCount(), 0);
        assert.equal(write.mock.callCount(), 0);
        assert.equal(editor.getSelectedText(), "hit");
      } finally {
        input.removeEventListener("blur", blur);
        write.mock.restore();
      }
    }
    source.setSelectedBufferRange([
      [0, 4],
      [0, 8],
    ]);
    control.showFind();
    assert.equal(find.findEditor.getSelectedText(), "here");
  });

  it("does not reselect empty or fully selected fields when repeating a command", (t) => {
    control.showProjectFind();
    const { findEditor } = project;
    const select = t.mock.method(findEditor, "selectAll");
    const show = t.mock.method(main.projectFindPanel, "show");
    control.showProjectFind();
    assert.equal(select.mock.callCount(), 0);
    findEditor.insertText("draft");
    control.showProjectFind();
    assert.equal(findEditor.getSelectedText(), "draft");
    control.showProjectFind();
    assert.equal(select.mock.callCount(), 1);
    assert.equal(show.mock.callCount(), 0);
    findEditor.insertText("replacement");
    assert.equal(findEditor.getText(), "replacement");
  });

  it("leaves a newer selection and focus intact if a visibility listener switches modes", (t) => {
    const source = lumine.workspace.getActiveTextEditor();
    source.setSelectedBufferRange([
      [0, 0],
      [0, 3],
    ]);
    find.findEditor.setText("keep");
    const focus = t.mock.method(project.findEditor.element, "focus");
    const sub = control.onDidChangeProjectFindVisibility((visible) => {
      if (visible) control.showReplace();
    });
    t.after(() => sub.dispose());
    control.showProjectFind();
    assert.equal(control.isProjectFindVisible(), false);
    assert.ok(find.replaceEditor.element.hasFocus(), "The replacement input owns focus");
    assert.equal(find.replaceEditor.getSelectedText(), "hit");
    assert.equal(find.findEditor.getText(), "keep");
    assert.equal(focus.mock.callCount(), 0);
  });

  it("accepts immediate input in each field and keeps both first frames stable after a switch", async (t) => {
    workspace.style.cssText = "position:fixed;left:0;top:0;width:900px;height:680px";
    const editor = lumine.workspace.getActiveTextEditor();
    const pane = lumine.workspace.paneForItem(editor);
    const next = lumine.workspace.buildTextEditor();
    t.after(() => next.destroy());
    next.setText("the next file");
    control.showProjectFind();
    const fields = [project.findEditor, project.replaceEditor, project.pathsEditor];
    const text = ["find", "replace", "src"];
    for (const [i, field] of fields.entries()) {
      if (i) project.focusNextElement(1);
      assert.ok(document.activeElement === field.element.getInputElement(), "Input focus " + i);
      field.insertText(text[i]);
    }
    project.focusNextElement(1);
    assert.equal(fields[0].getSelectedText(), text[0]);
    project.focusNextElement(-1);
    assert.equal(fields[2].getSelectedText(), text[2]);
    control.hideProjectFind();
    control.showProjectFind();
    assert.equal(fields[0].getSelectedText(), text[0]);
    pane.activateItem(next, { activatePane: true });
    const sample = async () => {
      await new Promise(requestAnimationFrame);
      assert.ok(
        document.activeElement === next.element.getInputElement(),
        "The new tab owns focus",
      );
      return fields.map((field, i) => {
        assert.equal(field.getText(), text[i]);
        const { top, width, height } = field.element.getBoundingClientRect();
        assert.ok(width > 0 && height > 0, "The field should be visible");
        return [top, width, height];
      });
    };
    const first = await sample();
    assert.deepEqual(await sample(), first);
  });

  it("cleans only populated find and replace fields and preserves the paths filter", (t) => {
    lumine.config.set("search-panel.cleanOnHide", true);
    control.showProjectFind();
    project.pathsEditor.setText("src");
    const findWrite = t.mock.method(project.findEditor, "setText");
    const replaceWrite = t.mock.method(project.replaceEditor, "setText");
    control.hideProjectFind();
    assert.equal(findWrite.mock.callCount(), 0);
    assert.equal(replaceWrite.mock.callCount(), 0);
    control.showProjectFind();
    project.findEditor.insertText("query");
    project.replaceEditor.insertText("replace");
    control.hideProjectFind();
    assert.equal(project.findEditor.getText(), "");
    assert.equal(project.replaceEditor.getText(), "");
    assert.equal(project.pathsEditor.getText(), "src");
  });

  it("keeps the active search input focused through repeated result navigation", async (t) => {
    await find.search("hit");
    const input = find.findEditor.element.getInputElement();
    const blur = t.mock.fn();
    input.addEventListener("blur", blur);
    try {
      await find.findNext();
      assert.equal(lumine.workspace.getActiveTextEditor().getSelectedText(), "hit");
      await find.findPrevious();
      assert.ok(document.activeElement === input, "Keep keyboard input in Find");
      assert.equal(blur.mock.callCount(), 0);
    } finally {
      input.removeEventListener("blur", blur);
    }
  });

  it("does not navigate a new tab when a synchronous replacement triggers a switch", async (t) => {
    const source = lumine.workspace.getActiveTextEditor();
    const pane = lumine.workspace.paneForItem(source);
    const other = lumine.workspace.buildTextEditor();
    other.setText("hit on the other tab");
    await find.search("hit");
    find.replaceEditor.setText("changed");
    const lease = source.getBuffer().onDidChangeText(() => pane.activateItem(other));
    t.after(() => lease.dispose());
    await find.replaceNext();
    assert.match(source.getText(), /changed/);
    assert.ok(pane.getActiveItem() === other, "The listener switched to the new tab");
    assert.equal(other.getSelectedText(), "");
  });

  it("leaves options and the project status intact while drafting patterns", (t) => {
    const changes = new MutationObserver(() => {});
    t.after(() => changes.disconnect());
    for (const view of [find, project]) {
      changes.observe(view.element.querySelector(".options-label"), {
        attributes: true,
        childList: true,
        subtree: true,
      });
    }
    changes.observe(project.refs.descriptionLabel, { childList: true });
    find.search("hit");
    project.replaceEditor.setText("draft");
    project.pathsEditor.setText("src/**");
    assert.equal(changes.takeRecords().length, 0);
    assert.equal(project.refs.descriptionLabel.textContent, "Find in Project");
    assert.equal(find.refs.descriptionLabel.title, "2 results found for 'hit'");
    assert.equal(main.findOptions.replacePattern, "draft");
    main.findOptions.set({ caseSensitive: true });
    for (const view of [find, project]) {
      assert.equal(view.refs.caseOptionButton.getAttribute("aria-pressed"), "true");
      assert.match(view.refs.optionsLabel.textContent, /Case Sensitive/);
    }
    lumine.config.set("search-panel.enablePCRE2", true);
    assert.equal(project.refs.pcre2OptionButton.getAttribute("aria-pressed"), "true");
  });

  it("retires an edited query and uses the latest replacement when the pane opens", async (t) => {
    const opening = Promise.withResolvers();
    t.mock.method(project, "showResultPane", () => opening.promise);
    const search = t.mock.method(project.model, "search", async () => {});
    project.findEditor.setText("hit");
    const stale = project.search();
    project.findEditor.setText("here");
    opening.resolve();
    await stale;
    assert.equal(search.mock.callCount(), 0);
    const current = project.search();
    project.replaceEditor.setText("there");
    await current;
    assert.equal(search.mock.callCount(), 1);
    assert.deepEqual(search.mock.calls[0].arguments.slice(0, 3), ["here", "", "there"]);
  });

  it("keeps a slow search busy through replacement edits and clears the label on cancel", async (t) => {
    const scan = Promise.withResolvers();
    scan.promise.cancel = () => scan.resolve("cancelled");
    t.mock.method(lumine.workspace, "scan", () => scan.promise);
    const operation = project.model.search("hit", "", "");
    try {
      assert.equal(project.element.ariaBusy, "true");
      assert.equal(project.refs.descriptionLabel.textContent, "Find in Project");
      await conditionPromise(
        () => project.refs.descriptionLabel.textContent === "Searching...",
        "delayed project search status",
      );
      project.replaceEditor.setText("draft");
      assert.equal(project.refs.descriptionLabel.textContent, "Searching...");
    } finally {
      scan.resolve("cancelled");
      await operation;
    }
    assert.equal(project.element.ariaBusy, "false");
    assert.equal(project.refs.descriptionLabel.textContent, "Find in Project");
  });

  it("delays replacement progress and paints one count per batch of files", async (t) => {
    const { model, refs } = project;
    const height = workspace.style.height;
    workspace.style.height = "600px";
    t.after(() => {
      workspace.style.height = height;
    });
    const pane = await project.showResultPane();
    const list = pane.refs.resultsView.refs.listView.element;
    assert.ok(list.clientHeight > 0, "The project preview needs a visible viewport");
    t.mock.method(lumine.workspace, "scan", async (_regex, _options, publish) => {
      for (let i = 0; i < 32; i++) {
        publish({
          filePath: `file-${i}.txt`,
          previewReplacement: (_index, replacement) => replacement,
          matches: [
            {
              lineText: "hit",
              matchText: "hit",
              range: [
                [0, 0],
                [0, 3],
              ],
            },
          ],
        });
      }
    });
    await model.search("hit", "", "changed");
    const gate = Promise.withResolvers();
    let report;
    t.mock.method(lumine.workspace, "replaceSearchResults", (_text, _files, callback) => {
      report = callback;
      return gate.promise;
    });
    const operation = model.replace("changed", model.getPaths());
    try {
      assert.equal(refs.replacmentInfoBlock.style.display, "none");
      report({ replacements: 1 });
      project.replaceEditor.setText("next replacement");
      await conditionPromise(
        () => refs.replacmentInfoBlock.style.display === "",
        "delayed project replacement progress",
      );
      assert.equal(refs.replacmentInfo.textContent, "Replaced 1 of 32 files");
      const render = t.mock.method(project, "renderReplacementProgress");
      for (let i = 1; i < 32; i++) report({ replacements: 1 });
      assert.equal(render.mock.callCount(), 0);
      await lumine.views.getNextUpdatePromise();
      assert.equal(render.mock.callCount(), 1);
      assert.equal(refs.replacmentInfo.textContent, "Replaced 32 of 32 files");
    } finally {
      gate.resolve();
      await operation;
    }
    assert.equal(refs.replacmentInfoBlock.style.display, "none");
    assert.equal(model.replacedPathCount, 32);
    assert.equal(project.replaceEditor.getText(), "next replacement");
    await waitForFrames(
      () => list.querySelector(".replacement")?.textContent === "next replacement",
    );
    assert.equal(
      refs.descriptionLabel.textContent,
      "Replaced hit with changed 32 times in 32 files",
    );
    assert.equal(refs.descriptionLabel.title, refs.descriptionLabel.textContent);
    project.replaceEditor.setText("new draft");
    assert.equal(model.replacedPathCount, null);
    assert.equal(refs.descriptionLabel.textContent, "32 results found in 32 files");
  });
});
