const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const etch = require("@lumine-code/etch");
const ResultsModel = require("../../lib/results-model");
const { Result } = ResultsModel;

describe("search-panel integration", () => {
  let workspaceElement, editor, mainModule;

  beforeEach(async () => {
    lumine.config.set("core.excludeVcsIgnoredPaths", true);
    workspaceElement = lumine.views.getView(lumine.workspace);
    editor = await lumine.workspace.open();
    editor.setText("one two one\nthree one four\n");

    await lumine.packages.activatePackage("language-regex");
    await lumine.packages.activatePackage("language-text");

    // search-panel activates on command, so trigger one and await activation.
    const activationPromise = lumine.packages.activatePackage("search-panel");
    lumine.commands.dispatch(workspaceElement, "search-panel:show");
    const pkg = await activationPromise;
    assert.equal(fs.realpathSync(pkg.path), fs.realpathSync(path.resolve(__dirname, "../..")));
    mainModule = pkg.mainModule;
  });

  it("keeps live query updates nearest and explicit result jumps in the zone", () => {
    globalThis.attachToDOM(workspaceElement);
    lumine.config.set("search-panel.scrollToResultOnLiveSearch", false);
    mainModule.findView.findEditor.setText("two");
    mainModule.findView.search();
    mainModule.findView.findEditor.getElement().focus();
    lumine.config.set("editor.scrollZone", [25]);
    const scrollRequests = [];
    const subscription = editor.onDidRequestAutoscroll((request) => scrollRequests.push(request));
    lumine.config.set("search-panel.scrollToResultOnLiveSearch", true);

    mainModule.findView.findEditor.setText("one");
    mainModule.findView.liveSearch();

    assert.equal(editor.getSelectedText(), "one");
    assert.ok(scrollRequests.length > 0);
    assert.equal(
      scrollRequests.every((request) => request.options.mode[1] === 100),
      true,
    );
    scrollRequests.length = 0;
    mainModule.findView.findNext();
    assert.deepEqual(scrollRequests.at(-1).options.mode, [25, 25]);
    subscription.dispose();
  });

  describe("live search feedback", () => {
    let view, counter, progress;

    beforeEach(() => {
      globalThis.attachToDOM(workspaceElement);
      lumine.config.set("search-panel.liveSearchMinimumCharacters", 3);
      lumine.config.set("search-panel.scrollToResultOnLiveSearch", false);
      view = mainModule.findView;
      counter = view.refs.resultCounter;
      progress = view.element.querySelector(".options-label .search-progress");
    });

    function assertNeutral(busy = false) {
      assert.equal(view.element.ariaBusy, String(busy));
      assert.equal(view.element.matches(".has-results, .has-no-results"), false);
      assert.equal(counter.textContent, "");
      assert.equal(view.refs.descriptionLabel.textContent, "Find in Current Buffer");
    }

    it("clears stale counts as soon as typing starts and preserves explicit short searches", async () => {
      await view.search("one");
      assert.equal(counter.textContent, "3 found");
      view.findEditor.setText("on");
      assertNeutral();
      await view.liveSearch();
      assertNeutral();
      assert.equal(view.target.getResultCount(), 0);
      assert.equal(view.findEditor.getText(), "on");
      await view.findNext();
      await view.liveSearch();
      assert.equal(editor.getSelectedText(), "on");
      assert.equal(view.target.getResultCount(), 3);
      assert.ok(view.element.classList.contains("has-results"));
      view.findEditor.setText("");
      await view.liveSearch();
      assertNeutral();
    });

    it("ignores an earlier scan finishing before the new live search starts", async (t) => {
      editor.setText("one\n" + "background\n".repeat(14000));
      const previous = view.search("one");
      assertNeutral(true);
      // Hold only the new draft. The previous scan can span several frames
      // on a busy runner and must not restore its counter in the meantime.
      const queued = t.mock.method(view, "queueLiveSearch", () => {});
      view.findEditor.setText("missing");
      assert.equal(queued.mock.callCount(), 1);
      queued.mock.restore();
      assertNeutral();
      await previous;
      assert.equal(view.target.getFindOptions().findPattern, "one");
      assertNeutral();
      const current = view.liveSearch();
      assertNeutral(true);
      await current;
      assert.equal(view.element.ariaBusy, "false");
      assert.ok(view.element.classList.contains("has-no-results"));
      assert.equal(counter.textContent, "no results");
    });

    it("keeps the newer result when an older scan finishes after its replacement", async (t) => {
      editor.setText("one\n" + "background\n".repeat(14000));
      const previous = view.search("one");
      const [session] = mainModule.findModel.sessions;
      const collect = session.collect.bind(session);
      const ready = Promise.withResolvers();
      const release = Promise.withResolvers();
      t.mock.method(session, "collect", async (options) => {
        const result = await collect(options);
        ready.resolve();
        await release.promise;
        return result;
      });
      try {
        await ready.promise;
        view.findEditor.setText("missing");
        await view.liveSearch();
        assert.equal(counter.textContent, "no results");
      } finally {
        release.resolve();
        await previous;
      }
      assert.equal(view.element.ariaBusy, "false");
      assert.ok(view.element.classList.contains("has-no-results"));
      assert.equal(counter.textContent, "no results");
    });

    it("delays the spinner without moving the options and keeps partial counts neutral", async (t) => {
      editor.setText("one\n" + "background\n".repeat(14000));
      const gate = Promise.withResolvers();
      const position = () => view.refs.regexOptionButton.getBoundingClientRect().left;
      const left = position();
      const search = view.search("one");
      // Let the real session publish its first hit, then hold completion.
      const [session] = mainModule.findModel.sessions;
      const collect = session.collect.bind(session);
      t.mock.method(session, "collect", async (options) => {
        const result = await collect(options);
        await gate.promise;
        return result;
      });
      try {
        assertNeutral(true);
        assert.equal(getComputedStyle(progress).visibility, "hidden");
        await conditionPromise(
          () => counter.textContent === "1+" && getComputedStyle(progress).visibility === "visible",
          "search spinner",
        );
        assert.equal(position(), left);
        assert.equal(counter.textContent, "1+");
        assert.equal(view.element.matches(".has-results, .has-no-results"), false);
        assert.equal(view.element.ariaBusy, "true");
      } finally {
        gate.resolve();
        await search;
      }
      assert.equal(getComputedStyle(progress).visibility, "hidden");
      assert.equal(view.element.ariaBusy, "false");
      assert.equal(position(), left);
      assert.equal(counter.textContent, "1 found");
      assert.ok(view.element.classList.contains("has-results"));
    });
  });

  describe("activation and services", () => {
    it("registers search fields as inputs until deactivation", async () => {
      const searchEditors = [mainModule.findView.findEditor, mainModule.findView.replaceEditor];
      mainModule.createProjectFindView();
      searchEditors.push(
        mainModule.projectFindView.findEditor,
        mainModule.projectFindView.replaceEditor,
        mainModule.projectFindView.pathsEditor,
      );

      for (const searchEditor of searchEditors) {
        assert.equal(lumine.textEditors.roleFor(searchEditor), "input");
      }

      await lumine.packages.deactivatePackage("search-panel");

      for (const searchEditor of searchEditors) {
        assert.equal(lumine.textEditors.roleFor(searchEditor), null);
      }
    });

    it("exposes the search-panel service", () => {
      const service = mainModule.provideSearchControl();
      assert.equal(typeof service.search, "function");
      assert.equal(typeof service.getSearchState, "function");
      let provided;
      const lease = lumine.packages.serviceHub.consume("search.control", "^2.0.0", (value) => {
        provided = value;
      });
      assert.equal(typeof provided?.getSearchState, "function");
      lease.dispose();
      assert.equal(typeof service.projectSearch, "function");
      assert.equal(typeof service.showFind, "function");
      assert.equal(typeof service.resultsMarkerLayerForTextEditor, "function");
    });

    it("releases detached result models and destroys the remaining models on deactivation", async (t) => {
      const sharedModel = mainModule.resultsModel;
      const detachedModel = mainModule.createResultsModel(mainModule.findOptions);
      t.mock.method(sharedModel, "destroy");
      t.mock.method(detachedModel, "destroy");

      mainModule.destroyResultsModel(detachedModel);

      assert.equal(detachedModel.destroy.mock.callCount(), 1);
      assert.equal(mainModule.resultsModels.has(detachedModel), false);

      await lumine.packages.deactivatePackage("search-panel");

      assert.ok(sharedModel.destroy.mock.callCount() > 0);
      assert.equal(detachedModel.destroy.mock.callCount(), 1);
    });

    it("reattaches a detached results pane to the shared model and its events", async (t) => {
      mainModule.createProjectFindView();
      const pane = mainModule.projectFindView.createResultsPane();

      await pane.dontOverrideTab();
      const detachedModel = pane.model;
      const sharedModel = mainModule.projectFindView.model;
      t.mock.method(detachedModel, "destroy");

      const firstResult = Result.create({
        filePath: "C:\\project\\first.txt",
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
      });
      sharedModel.addResult(firstResult.filePath, firstResult);

      await pane.dontOverrideTab();

      assert.equal(pane.model, sharedModel);
      assert.equal(pane.refs.resultsView.model, sharedModel);
      assert.deepEqual(
        pane.refs.resultsView.resultRowGroups.map((group) => group.result.filePath),
        [firstResult.filePath],
      );
      assert.equal(detachedModel.destroy.mock.callCount(), 1);
      assert.equal(mainModule.resultsModels.has(detachedModel), false);

      const secondResult = Result.create({
        filePath: "C:\\project\\second.txt",
        matches: [
          {
            range: [
              [0, 0],
              [0, 3],
            ],
            matchText: "two",
            lineText: "two",
          },
        ],
      });
      sharedModel.addResult(secondResult.filePath, secondResult);
      sharedModel.emitter.emit("did-finish-searching", sharedModel.getResultsSummary());

      assert.deepEqual(
        pane.refs.resultsView.resultRowGroups.map((group) => group.result.filePath),
        [firstResult.filePath, secondResult.filePath],
      );
      assert.equal(pane.searchResults.matchCount, 2);

      pane.destroy();
      await etch.destroy(pane);
    });
  });

  describe("the buffer find panel", () => {
    it("keeps the find panel and dock open when close comes from a dock", async (t) => {
      globalThis.attachToDOM(workspaceElement);
      lumine.commands.dispatch(workspaceElement, "search-panel:show");
      const element = document.createElement("div");
      const item = { element, getTitle: () => "Dock item", getDefaultLocation: () => "left" };
      await lumine.workspace.open(item);
      t.mock.method(
        lumine.workspace.getCenter().getActivePane(),
        "shouldPromptToSaveItem",
        () => false,
      );

      await lumine.commands.dispatch(element, "core:close");

      assert.equal(mainModule.findPanel.isVisible(), true);
      assert.ok(lumine.workspace.getLeftDock().getPaneItems().includes(item));
      assert.equal(editor.isDestroyed(), true);
    });

    for (const surface of ["find field", "project paths field", "workspace"]) {
      it(`closes the center editor from the ${surface} while keeping both panels open`, async (t) => {
        globalThis.attachToDOM(workspaceElement);
        lumine.commands.dispatch(workspaceElement, "search-panel:project-show");
        lumine.commands.dispatch(workspaceElement, "search-panel:show");
        mainModule.projectFindPanel.show();
        t.mock.method(
          lumine.workspace.getCenter().getActivePane(),
          "shouldPromptToSaveItem",
          () => false,
        );
        const target =
          surface === "find field"
            ? mainModule.findView.findEditor.element
            : surface === "project paths field"
              ? mainModule.projectFindView.pathsEditor.element
              : workspaceElement;

        await lumine.commands.dispatch(target, "core:close");

        assert.equal(editor.isDestroyed(), true);
        assert.equal(mainModule.findPanel.isVisible(), true);
        assert.equal(mainModule.projectFindPanel.isVisible(), true);
      });
    }

    it("hides only the find panel when cancel comes from a search field", async (t) => {
      globalThis.attachToDOM(workspaceElement);
      lumine.commands.dispatch(workspaceElement, "search-panel:project-show");
      lumine.commands.dispatch(workspaceElement, "search-panel:show");
      mainModule.projectFindPanel.show();
      t.mock.method(lumine.workspace, "closeActivePaneItemOrEmptyPaneOrWindow", () => {});

      await lumine.commands.dispatch(mainModule.findView.findEditor.element, "core:cancel");

      assert.equal(mainModule.findPanel.isVisible(), false);
      assert.equal(mainModule.projectFindPanel.isVisible(), true);
      assert.equal(lumine.workspace.closeActivePaneItemOrEmptyPaneOrWindow.mock.callCount(), 0);
      assert.equal(editor.isDestroyed(), false);
    });

    it("hides only the project find panel when cancel comes from its paths field", async (t) => {
      globalThis.attachToDOM(workspaceElement);
      lumine.commands.dispatch(workspaceElement, "search-panel:show");
      lumine.commands.dispatch(workspaceElement, "search-panel:project-show");
      mainModule.findPanel.show();
      t.mock.method(lumine.workspace, "closeActivePaneItemOrEmptyPaneOrWindow", () => {});

      await lumine.commands.dispatch(mainModule.projectFindView.pathsEditor.element, "core:cancel");

      assert.equal(mainModule.projectFindPanel.isVisible(), false);
      assert.equal(mainModule.findPanel.isVisible(), true);
      assert.equal(lumine.workspace.closeActivePaneItemOrEmptyPaneOrWindow.mock.callCount(), 0);
      assert.equal(editor.isDestroyed(), false);
    });

    it("uses Tree-sitter grammars for regex patterns and replacements", () => {
      mainModule.findOptions.set({ useRegex: true });

      const findGrammar = mainModule.findView.findEditor.getGrammar();
      const replaceGrammar = mainModule.findView.replaceEditor.getGrammar();
      assert.equal(findGrammar.scopeName, "source.regexp");
      assert.equal(findGrammar.constructor.name, "TreeSitterGrammar");
      assert.equal(replaceGrammar.scopeName, "source.regexp.replacement");
      assert.equal(replaceGrammar.constructor.name, "TreeSitterGrammar");

      mainModule.findOptions.set({ useRegex: false });
      assert.equal(mainModule.findView.findEditor.getGrammar().scopeName, "text.plain");
      assert.equal(mainModule.findView.replaceEditor.getGrammar().scopeName, "text.plain");
    });

    it("shows and hides with the toggle command", () => {
      lumine.commands.dispatch(workspaceElement, "search-panel:show");
      assert.equal(mainModule.findPanel.isVisible(), true);
      assert.ok(workspaceElement.querySelector(".search-panel") instanceof HTMLElement);

      lumine.commands.dispatch(workspaceElement, "search-panel:toggle");
      assert.equal(mainModule.findPanel.isVisible(), false);
    });

    it("selects the next match found for the typed pattern", () => {
      lumine.commands.dispatch(workspaceElement, "search-panel:show");
      mainModule.findView.findEditor.setText("one");
      lumine.commands.dispatch(workspaceElement, "search-panel:find-next");

      assert.equal(mainModule.findModel.markers.length, 3);
      assert.equal(editor.getSelectedText(), "one");
    });

    it("routes selection commands through the active find view", () => {
      editor.setSelectedBufferRange([
        [0, 4],
        [0, 7],
      ]);

      lumine.commands.dispatch(workspaceElement, "search-panel:use-selection-as-find-pattern");

      assert.equal(mainModule.findView.findEditor.getText(), "two");
    });

    it("replaces the current match in place", () => {
      lumine.commands.dispatch(workspaceElement, "search-panel:show");
      mainModule.findView.findEditor.setText("two");
      mainModule.findView.replaceEditor.setText("2");
      lumine.commands.dispatch(workspaceElement, "search-panel:find-next");
      lumine.commands.dispatch(workspaceElement, "search-panel:replace-current");

      assert.ok(editor.getText().includes("2"));
      assert.ok(!editor.getText().includes("two"));
    });

    // A pattern with several matches, so the move after the replacement has
    // somewhere to land: navigate() beeps out early once the last result is
    // gone, and would leave focus wherever it already was.
    it("replaces without pulling focus out of the editor", () => {
      globalThis.attachToDOM(workspaceElement);
      lumine.commands.dispatch(workspaceElement, "search-panel:show");
      mainModule.findView.findEditor.setText("one");
      mainModule.findView.replaceEditor.setText("1");
      editor.element.focus();

      lumine.commands.dispatch(editor.element, "search-panel:replace-next");

      assert.ok(editor.getText().includes("1"));
      assert.equal(mainModule.findView.element.contains(document.activeElement), false);
    });

    it("keeps focus in the replace field when confirming from it", () => {
      globalThis.attachToDOM(workspaceElement);
      lumine.commands.dispatch(workspaceElement, "search-panel:show");
      mainModule.findView.findEditor.setText("one");
      mainModule.findView.replaceEditor.setText("1");
      mainModule.findView.replaceEditor.element.focus();

      lumine.commands.dispatch(mainModule.findView.replaceEditor.element, "core:confirm");

      assert.ok(editor.getText().includes("1"));
      assert.ok(mainModule.findView.replaceEditor.element.contains(document.activeElement));
    });

    it("replaces every match", () => {
      lumine.commands.dispatch(workspaceElement, "search-panel:show");
      mainModule.findView.findEditor.setText("one");
      mainModule.findView.replaceEditor.setText("1");
      lumine.commands.dispatch(workspaceElement, "search-panel:replace-all");

      assert.ok(!editor.getText().includes("one"));
      assert.equal((editor.getText().match(/1/g) || []).length, 3);
    });

    it("clears the search fields without focusing the panel", (t) => {
      const outsideElement = document.createElement("button");
      globalThis.attachToDOM(outsideElement);
      mainModule.findView.findEditor.setText("one");
      mainModule.findView.replaceEditor.setText("1");
      outsideElement.focus();
      const clear = t.mock.method(mainModule.findView, "clear");

      lumine.commands.dispatch(mainModule.findView.element, "search-panel:clear");

      assert.equal(clear.mock.callCount(), 1);
      assert.equal(mainModule.findView.findEditor.getText(), "");
      assert.equal(mainModule.findView.replaceEditor.getText(), "");
      assert.ok(outsideElement.contains(document.activeElement));
    });
  });

  describe("the project find panel", () => {
    it("uses Tree-sitter grammars for project regex patterns and replacements", () => {
      mainModule.createProjectFindView();
      mainModule.findOptions.set({ useRegex: true });

      const findGrammar = mainModule.projectFindView.findEditor.getGrammar();
      const replaceGrammar = mainModule.projectFindView.replaceEditor.getGrammar();
      assert.equal(findGrammar.scopeName, "source.regexp");
      assert.equal(findGrammar.constructor.name, "TreeSitterGrammar");
      assert.equal(replaceGrammar.scopeName, "source.regexp.replacement");
      assert.equal(replaceGrammar.constructor.name, "TreeSitterGrammar");
    });

    it("preserves overlapping buffer edits and marks the project replacement as conflicted", async () => {
      const projectDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "search-panel-replace-"));
      const openPath = path.join(projectDirectory, "open.txt");
      const closedPath = path.join(projectDirectory, "closed.txt");
      const openDiskText = "alpha beta disk";
      const openBufferText = "dirty buffer without matches";
      fs.writeFileSync(openPath, openDiskText);
      fs.writeFileSync(closedPath, "alpha beta disk");
      let projectEditor;

      try {
        lumine.project.setPaths([projectDirectory]);
        projectEditor = await lumine.workspace.open(openPath);
        await projectEditor.getBuffer().getFileWatchStartPromise();
        projectEditor.setText(openBufferText);

        const model = mainModule.resultsModel;
        await model.search("\\b(alpha|beta)\\b", "", "x$1x", {
          useRegex: true,
          caseSensitive: true,
        });

        assert.equal(model.getPathCount(), 2);
        assert.equal(model.getMatchCount(), 4);

        await model.replace("x$1x", model.getPaths());

        const summary = model.getResultsSummary();
        assert.equal(summary.replacementErrors, null);
        assert.equal(summary.replacedPathCount, 2);
        assert.equal(summary.replacementCount, 4);
        assert.equal(summary.matchCount, 0);
        assert.equal(projectEditor.getText(), openBufferText);
        assert.equal(projectEditor.getFileState(), "conflicted");
        assert.equal(fs.readFileSync(openPath, "utf8"), "xalphax xbetax disk");
        assert.equal(fs.readFileSync(closedPath, "utf8"), "xalphax xbetax disk");
      } finally {
        projectEditor?.destroy();
        lumine.project.setPaths([]);
        fs.rmSync(projectDirectory, { recursive: true, force: true });
      }
    });

    it("merges captured project replacements while retaining buffer-only matches and their undo history", async (t) => {
      const projectDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "search-panel-replace-"));
      const openPath = path.join(projectDirectory, "open.txt");
      const closedPath = path.join(projectDirectory, "closed.txt");
      const diskText = "header\nalpha beta disk\nfooter\n";
      const localText = "alpha beta only in buffer\n";
      const replacedDiskText = "header\nxalphax xbetax disk\nfooter\n";
      fs.writeFileSync(openPath, diskText);
      fs.writeFileSync(closedPath, diskText);
      let projectEditor, replacementSubscription;

      try {
        lumine.project.setPaths([projectDirectory]);
        projectEditor = await lumine.workspace.open(openPath);
        await projectEditor.getBuffer().getFileWatchStartPromise();
        projectEditor.buffer.insert([0, 0], localText);
        t.mock.method(projectEditor.buffer, "save");

        const model = mainModule.resultsModel;
        await model.search("\\b(alpha|beta)\\b", "", "x$1x", {
          useRegex: true,
          caseSensitive: true,
        });

        assert.equal(model.getPathCount(), 2);
        assert.equal(model.getMatchCount(), 4);
        replacementSubscription = model.onDidReplacePath((result) => {
          if (result.filePath === openPath) {
            assert.equal(projectEditor.getText(), localText + replacedDiskText);
            assert.equal(projectEditor.getFileState(), "modified");
          }
        });

        await model.replace("x$1x", model.getPaths());

        const summary = model.getResultsSummary();
        assert.equal(summary.replacementErrors, null);
        assert.equal(summary.replacedPathCount, 2);
        assert.equal(summary.replacementCount, 4);
        assert.equal(summary.matchCount, 0);
        assert.equal(projectEditor.getText(), localText + replacedDiskText);
        assert.equal(projectEditor.getFileState(), "modified");
        assert.equal(projectEditor.buffer.save.mock.callCount(), 0);
        assert.equal(fs.readFileSync(openPath, "utf8"), replacedDiskText);
        assert.equal(fs.readFileSync(closedPath, "utf8"), replacedDiskText);

        projectEditor.undo();

        assert.equal(projectEditor.getText(), localText + diskText);
        assert.equal(projectEditor.getFileState(), "modified");
        assert.equal(fs.readFileSync(openPath, "utf8"), replacedDiskText);

        projectEditor.redo();

        assert.equal(projectEditor.getText(), localText + replacedDiskText);
        assert.equal(projectEditor.getFileState(), "modified");
      } finally {
        replacementSubscription?.dispose();
        projectEditor?.destroy();
        lumine.project.setPaths([]);
        fs.rmSync(projectDirectory, { recursive: true, force: true });
      }
    });

    it("does not show the buffer panel when its command activates the package", async () => {
      await lumine.packages.deactivatePackage("search-panel");

      const activationPromise = lumine.packages.activatePackage("search-panel");
      const dispatchPromise = lumine.commands.dispatch(
        workspaceElement,
        "search-panel:project-show",
      );
      const [pkg] = await Promise.all([activationPromise, dispatchPromise]);
      mainModule = pkg.mainModule;

      // The marker layer's visibility subscription creates the buffer panel at
      // activation, so existence is no longer the tell — visibility is.
      assert.equal(mainModule.findPanel.isVisible(), false);
      assert.equal(mainModule.projectFindPanel.isVisible(), true);
    });

    it("shows with the project-show command", () => {
      lumine.commands.dispatch(workspaceElement, "search-panel:project-show");
      assert.equal(mainModule.projectFindPanel.isVisible(), true);
      assert.ok(workspaceElement.querySelector(".search-panel-project") instanceof HTMLElement);
    });

    it("routes selection commands through the visible project view", () => {
      lumine.commands.dispatch(workspaceElement, "search-panel:project-show");
      editor.setSelectedBufferRange([
        [0, 4],
        [0, 7],
      ]);

      lumine.commands.dispatch(workspaceElement, "search-panel:use-selection-as-find-pattern");

      assert.equal(mainModule.projectFindView.findEditor.getText(), "two");
    });

    it("orders search options by regex engine, case, and word matching", () => {
      lumine.commands.dispatch(workspaceElement, "search-panel:project-show");

      const optionClasses = Array.from(
        workspaceElement.querySelectorAll(".search-panel-project .btn-group-options > .btn"),
      ).map((button) => [...button.classList].find((className) => className.startsWith("option-")));

      assert.deepEqual(optionClasses, [
        "option-regex",
        "option-pcre2",
        "option-case-sensitive",
        "option-whole-word",
        "option-include-ignored-names",
        "option-include-vcs-ignored-paths",
      ]);
    });

    it("includes ignored names only for the current search when selected", () => {
      lumine.commands.dispatch(workspaceElement, "search-panel:project-show");
      const button = workspaceElement.querySelector(".option-include-ignored-names");

      assert.equal(mainModule.resultsModel.getFindOptions().useCoreIgnoredNames, true);
      assert.equal(button.classList.contains("selected"), false);

      button.click();

      assert.deepEqual(lumine.config.get("search-panel.ignoredNames"), []);
      assert.equal(mainModule.resultsModel.getFindOptions().useCoreIgnoredNames, false);
      assert.equal(button.classList.contains("selected"), true);
    });

    it("includes VCS-ignored files only for the current search when selected", () => {
      lumine.commands.dispatch(workspaceElement, "search-panel:project-show");
      const button = workspaceElement.querySelector(".option-include-vcs-ignored-paths");

      assert.equal(mainModule.resultsModel.getFindOptions().excludeVcsIgnoredPaths, true);
      assert.equal(button.classList.contains("selected"), false);

      button.click();

      assert.equal(lumine.config.get("core.excludeVcsIgnoredPaths"), true);
      assert.equal(mainModule.resultsModel.getFindOptions().excludeVcsIgnoredPaths, false);
      assert.equal(button.classList.contains("selected"), true);
    });

    it("updates the option when the core VCS ignore preference changes", () => {
      lumine.commands.dispatch(workspaceElement, "search-panel:project-show");
      const button = workspaceElement.querySelector(".option-include-vcs-ignored-paths");

      lumine.config.set("core.excludeVcsIgnoredPaths", false);

      assert.equal(mainModule.resultsModel.getFindOptions().excludeVcsIgnoredPaths, false);
      assert.equal(button.classList.contains("selected"), true);
    });

    it("clears the search fields without focusing the panel", (t) => {
      const outsideElement = document.createElement("button");
      globalThis.attachToDOM(outsideElement);
      lumine.commands.dispatch(workspaceElement, "search-panel:project-show");
      mainModule.projectFindView.findEditor.setText("one");
      mainModule.projectFindView.replaceEditor.setText("1");
      mainModule.projectFindView.pathsEditor.setText("src");
      outsideElement.focus();
      const clear = t.mock.method(mainModule.projectFindView, "clear");

      lumine.commands.dispatch(mainModule.projectFindView.element, "search-panel:clear");

      assert.equal(clear.mock.callCount(), 1);
      assert.equal(mainModule.projectFindView.findEditor.getText(), "");
      assert.equal(mainModule.projectFindView.replaceEditor.getText(), "");
      assert.equal(mainModule.projectFindView.pathsEditor.getText(), "");
      assert.ok(outsideElement.contains(document.activeElement));
    });
  });

  describe("command lifecycle", () => {
    it("owns exactly one results opener across deactivation and reactivation", async () => {
      const activeCount = lumine.workspace.getOpeners().length;

      await lumine.packages.deactivatePackage("search-panel");
      assert.equal(lumine.workspace.getOpeners().length, activeCount - 1);

      await lumine.packages.activatePackage("search-panel");
      assert.equal(lumine.workspace.getOpeners().length, activeCount);

      await lumine.packages.deactivatePackage("search-panel");
      await lumine.packages.activatePackage("search-panel");
      assert.equal(lumine.workspace.getOpeners().length, activeCount);
    });

    it("keeps pattern-dependent commands cold and restores selection-derived commands after reactivation", async (t) => {
      await lumine.packages.deactivatePackage("search-panel");
      await lumine.packages.startPackage("search-panel");
      mainModule = lumine.packages.getActivePackage("search-panel").mainModule;
      let createFindView = t.mock.method(mainModule, "createFindView");
      const findNext = t.mock.method(mainModule.ensureRuntime().FindView.prototype, "findNext");
      assert.equal(lumine.packages.getPackageLifecycleState("search-panel"), "active");

      const hasCommand = (name) =>
        lumine.commands
          .findCommands({ target: workspaceElement })
          .some(({ name: commandName }) => commandName === name);

      await lumine.commands.dispatch(workspaceElement, "search-panel:find-next");
      assert.equal(createFindView.mock.callCount(), 0);
      assert.equal(lumine.commands.canDispatch(workspaceElement, "search-panel:find-next"), false);
      await lumine.commands.dispatch(workspaceElement, "search-panel:find-next-selected");
      assert.equal(lumine.packages.getPackageLifecycleState("search-panel"), "active");
      assert.equal(hasCommand("search-panel:find-next"), true);
      assert.notEqual(mainModule.findView, null);
      assert.ok(createFindView.mock.callCount() > 0);
      assert.equal(findNext.mock.callCount(), 1);

      await lumine.packages.deactivatePackage("search-panel");
      assert.equal(hasCommand("search-panel:find-next"), false);
      await lumine.packages.startPackage("search-panel");
      mainModule = lumine.packages.getActivePackage("search-panel").mainModule;
      createFindView = t.mock.method(mainModule, "createFindView");
      createFindView.mock.resetCalls();
      editor.setSelectedBufferRange([
        [0, 0],
        [0, 3],
      ]);

      await lumine.commands.dispatch(workspaceElement, "search-panel:replace-next");
      assert.equal(createFindView.mock.callCount(), 0);
      await lumine.commands.dispatch(
        workspaceElement,
        "search-panel:use-selection-as-replace-pattern",
      );
      assert.equal(lumine.packages.getPackageLifecycleState("search-panel"), "active");
      assert.equal(hasCommand("search-panel:replace-next"), true);
      assert.notEqual(mainModule.findView, null);
      assert.ok(createFindView.mock.callCount() > 0);
      assert.equal(mainModule.findView.replaceEditor.getText(), "one");
    });
  });
});
