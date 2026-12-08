const path = require("path");
const { TextEditor, Disposable, CompositeDisposable } = require("lumine");
const { pluralize } = require("./helpers");
const etch = require("@lumine-code/etch");
const Util = require("./util");
const { getSelectionText, getWordText, reportQueryError } = require("./selection-query");
const ResultsPaneView = require("./results-pane");
const $ = etch.dom;

module.exports = class ProjectFindView {
  constructor(
    model,
    {
      findBuffer,
      replaceBuffer,
      pathsBuffer,
      findHistoryCycler,
      replaceHistoryCycler,
      pathsHistoryCycler,
    },
  ) {
    this.model = model;
    this.findBuffer = findBuffer;
    this.replaceBuffer = replaceBuffer;
    this.pathsBuffer = pathsBuffer;
    this.findHistoryCycler = findHistoryCycler;
    this.replaceHistoryCycler = replaceHistoryCycler;
    this.pathsHistoryCycler = pathsHistoryCycler;
    this.directoryScope = null;
    this.subscriptions = new CompositeDisposable();
    this.modelSubscriptions = new CompositeDisposable();
    this.editorSubscriptions = new CompositeDisposable();

    etch.initialize(this);

    this.subscriptions.add(
      lumine.textEditors.add(this.refs.findEditor, { role: "input" }),
      lumine.textEditors.add(this.refs.replaceEditor, { role: "input" }),
      lumine.textEditors.add(this.refs.pathsEditor, { role: "input" }),
      lumine.config.observe("core.excludeVcsIgnoredPaths", (newValue) => {
        this.model.getFindOptions().set({ excludeVcsIgnoredPaths: newValue });
      }),
    );

    this.handleEvents();

    this.subscriptions.add(
      this.findHistoryCycler.addEditorElement(this.findEditor.element),
      this.replaceHistoryCycler.addEditorElement(this.replaceEditor.element),
      this.pathsHistoryCycler.addEditorElement(this.pathsEditor.element),
    );

    this.onlyRunIfChanged = true;

    this.clearMessages();
    this.updateOptionViews();
    this.updateSyntaxHighlighting();
  }

  update() {}

  render() {
    return $.div(
      { tabIndex: -1, className: "search-panel search-panel-project padded" },
      $.header(
        { className: "header" },
        $.button(
          {
            ref: "closeButton",
            type: "button",
            className: "header-item close-button pull-right native-key-bindings",
            attributes: { "aria-label": "Close project find panel" },
          },
          $.i({
            className: "icon icon-x",
            attributes: { "aria-hidden": "true" },
          }),
        ),
        $.span({
          ref: "descriptionLabel",
          className: "header-item description",
        }),
        $.span(
          { className: "header-item options-label pull-right" },
          $.span({}, "Finding with Options: "),
          $.span({ ref: "optionsLabel", className: "options" }),
          $.span(
            { className: "btn-group btn-toggle btn-group-options" },
            $.button(
              {
                ref: "regexOptionButton",
                type: "button",
                className: "btn option-regex native-key-bindings",
                attributes: { "aria-label": "Use Regex" },
              },
              $.svg({
                className: "icon",
                attributes: { "aria-hidden": "true" },
                innerHTML: `<use xlink:href="#search-panel-icon-regex" />`,
              }),
            ),
            $.button(
              {
                ref: "pcre2OptionButton",
                type: "button",
                className: "btn option-pcre2 native-key-bindings",
                attributes: { "aria-label": "Use PCRE2 Regex Engine" },
              },
              $.svg({
                className: "icon",
                attributes: { "aria-hidden": "true" },
                innerHTML: `<use xlink:href="#search-panel-icon-pcre2" />`,
              }),
            ),
            $.button(
              {
                ref: "caseOptionButton",
                type: "button",
                className: "btn option-case-sensitive native-key-bindings",
                attributes: { "aria-label": "Match Case" },
              },
              $.svg({
                className: "icon",
                attributes: { "aria-hidden": "true" },
                innerHTML: `<use xlink:href="#search-panel-icon-case" />`,
              }),
            ),
            $.button(
              {
                ref: "wholeWordOptionButton",
                type: "button",
                className: "btn option-whole-word native-key-bindings",
                attributes: { "aria-label": "Whole Word" },
              },
              $.svg({
                className: "icon",
                attributes: { "aria-hidden": "true" },
                innerHTML: `<use xlink:href="#search-panel-icon-word" />`,
              }),
            ),
            $.button(
              {
                ref: "includeIgnoredNamesOptionButton",
                type: "button",
                className: "btn option-include-ignored-names native-key-bindings",
                attributes: { "aria-label": "Include Ignored Names" },
              },
              $.svg({
                className: "icon",
                attributes: { "aria-hidden": "true" },
                innerHTML: `<use xlink:href="#search-panel-icon-include-ignored" />`,
              }),
            ),
            $.button(
              {
                ref: "includeVcsIgnoredPathsOptionButton",
                type: "button",
                className: "btn option-include-vcs-ignored-paths native-key-bindings",
                attributes: { "aria-label": "Include VCS-Ignored Files" },
              },
              $.i({
                className: "icon icon-git-branch",
                attributes: { "aria-hidden": "true" },
              }),
            ),
          ),
        ),
      ),

      $.section(
        { ref: "replacmentInfoBlock", className: "input-block" },
        $.progress({ ref: "replacementProgress", className: "inline-block" }),
        $.span(
          { ref: "replacmentInfo", className: "inline-block" },
          "Replaced 2 files of 10 files",
        ),
      ),

      $.section(
        { className: "input-block find-container" },
        $.div(
          {
            className: "input-block-item input-block-item--flex editor-container",
          },
          etch.dom(TextEditor, {
            ref: "findEditor",
            mini: true,
            placeholderText: "Find in project",
            buffer: this.findBuffer,
          }),
        ),
        $.div(
          { className: "input-block-item" },
          $.div(
            { className: "btn-group btn-group-find" },
            $.button({ ref: "findAllButton", className: "btn" }, "Find All"),
          ),
        ),
      ),

      $.section(
        { className: "input-block replace-container" },
        $.div(
          {
            className: "input-block-item input-block-item--flex editor-container",
          },
          etch.dom(TextEditor, {
            ref: "replaceEditor",
            mini: true,
            placeholderText: "Replace in project",
            buffer: this.replaceBuffer,
          }),
        ),
        $.div(
          { className: "input-block-item" },
          $.div(
            { className: "btn-group btn-group-replace-all" },
            $.button({ ref: "replaceAllButton", className: "btn disabled" }, "Replace All"),
          ),
        ),
      ),

      $.section(
        { className: "input-block paths-container" },
        $.div(
          { ref: "pathsField", className: "input-block-item editor-container" },
          etch.dom(TextEditor, {
            ref: "pathsEditor",
            mini: true,
            placeholderText:
              'Glob pattern: `src/**` to search in "src"; `**/*.js` for all JavaScript files; `!src/**` to exclude "src"; `**/*.ts,!dist/**` to combine patterns',
            buffer: this.pathsBuffer,
          }),
        ),
        $.div(
          {
            ref: "directoryScopeField",
            className: "input-block-item directory-scope",
            attributes: { hidden: "" },
          },
          $.span({ ref: "directoryScopeLabel" }),
          $.button(
            {
              ref: "clearDirectoryScopeButton",
              type: "button",
              className: "btn",
              attributes: { "aria-label": "Clear folder scope" },
            },
            "Clear",
          ),
        ),
      ),
    );
  }

  get findEditor() {
    return this.refs.findEditor;
  }
  get replaceEditor() {
    return this.refs.replaceEditor;
  }
  get pathsEditor() {
    return this.refs.pathsEditor;
  }

  destroy() {
    if (this.destroyed) return this.destruction;
    this.destroyed = true;
    this.subscriptions?.dispose();
    this.tooltipSubscriptions?.dispose();
    this.replaceTooltipSubscriptions?.dispose();
    this.modelSubscriptions?.dispose();
    this.editorSubscriptions?.dispose();

    this.model = null;
    return (this.destruction = etch.destroy(this));
  }

  setPanel(panel) {
    this.panel = panel;
    this.subscriptions.add(
      this.panel.onDidChangeVisible((visible) => {
        if (visible) {
          this.didShow();
        } else {
          this.didHide();
        }
      }),
    );
  }

  didShow() {
    lumine.views.getView(lumine.workspace).classList.add("find-visible");
    if (this.tooltipSubscriptions != null) {
      return;
    }

    this.updateReplaceAllButtonEnablement();
    this.tooltipSubscriptions = new CompositeDisposable(
      lumine.tooltips.add(this.refs.closeButton, {
        title: 'Close Panel <span class="keystroke">Esc</span>',
        html: true,
      }),

      lumine.tooltips.add(this.refs.regexOptionButton, {
        title: "Use Regex",
        keyBindingCommand: "search-panel:project-toggle-regex-option",
        keyBindingTarget: this.findEditor.element,
      }),

      lumine.tooltips.add(this.refs.caseOptionButton, {
        title: "Match Case",
        keyBindingCommand: "search-panel:project-toggle-case-option",
        keyBindingTarget: this.findEditor.element,
      }),

      lumine.tooltips.add(this.refs.wholeWordOptionButton, {
        title: "Whole Word",
        keyBindingCommand: "search-panel:project-toggle-whole-word-option",
        keyBindingTarget: this.findEditor.element,
      }),

      lumine.tooltips.add(this.refs.includeIgnoredNamesOptionButton, {
        title: "Include Ignored Names",
        keyBindingCommand: "search-panel:project-toggle-include-ignored-names-option",
        keyBindingTarget: this.findEditor.element,
      }),

      lumine.tooltips.add(this.refs.includeVcsIgnoredPathsOptionButton, {
        title: "Include VCS-Ignored Files",
        keyBindingCommand: "search-panel:project-toggle-include-vcs-ignored-paths-option",
        keyBindingTarget: this.findEditor.element,
      }),

      lumine.tooltips.add(this.refs.findAllButton, {
        title: "Find All",
        keyBindingCommand: "search-panel:search",
        keyBindingTarget: this.findEditor.element,
      }),

      lumine.tooltips.add(this.refs.pcre2OptionButton, {
        title: "Use PCRE2 Regex Engine",
      }),
    );
  }

  didHide() {
    this.hideAllTooltips();
    if (lumine.config.get("search-panel.cleanOnHide")) {
      this.findEditor.setText("");
      this.replaceEditor.setText("");
    }
    let workspaceElement = lumine.views.getView(lumine.workspace);
    workspaceElement.focus();
    workspaceElement.classList.remove("find-visible");
  }

  hideAllTooltips() {
    this.tooltipSubscriptions.dispose();
    this.tooltipSubscriptions = null;
  }

  handleEvents() {
    this.subscriptions.add(
      lumine.commands.add(this.element, {
        "search-panel:focus-next": {
          description: "Move focus to the next field of the panel.",
          didDispatch: () => this.focusNextElement(1),
        },
        "search-panel:focus-previous": {
          description: "Move focus to the previous field of the panel.",
          didDispatch: () => this.focusNextElement(-1),
        },
        "core:confirm": () => this.confirm(),
        "core:cancel": (event) => {
          event.stopPropagation();
          this.panel?.hide();
        },
        "search-panel:project-confirm": {
          description: "Run the search across every file the panel covers.",
          didDispatch: () => this.confirm(),
        },
        "search-panel:project-toggle-regex-option": {
          description: "Read the find pattern as a regular expression.",
          didDispatch: () => this.toggleRegexOption(),
        },
        "search-panel:project-toggle-case-option": {
          description: "Require the match to have the case the pattern is written in.",
          didDispatch: () => this.toggleCaseOption(),
        },
        "search-panel:project-toggle-whole-word-option": {
          description: "Match whole words only, never a part of a longer one.",
          didDispatch: () => this.toggleWholeWordOption(),
        },
        "search-panel:project-toggle-include-ignored-names-option": {
          description: "Search names excluded by the core and package ignore lists as well.",
          didDispatch: () => this.toggleIncludeIgnoredNamesOption(),
        },
        "search-panel:project-toggle-include-vcs-ignored-paths-option": {
          description: "Search the files the repository ignores as well.",
          didDispatch: () => this.toggleIncludeVcsIgnoredPathsOption(),
        },
        "search-panel:project-replace-all": {
          description: "Replace every match in every file the search found.",
          isAvailable: () => Boolean(this.model && !this.model.destroyed && this.canReplaceResults),
          didDispatch: () => this.replaceAll(),
        },
      }),
    );

    let updateInterfaceForSearching = () => {
      this.setInfoMessage("Searching...");
      this.updateReplaceAllButtonEnablement();
    };

    let updateInterfaceForResults = (results) => {
      if (results.matchCount === 0 && results.findPattern === "") {
        this.clearMessages();
      } else {
        this.generateResultsMessage(results);
      }
      this.updateReplaceAllButtonEnablement();
    };

    const resetInterface = () => {
      this.clearMessages();
      this.updateReplaceAllButtonEnablement(null);
    };
    this.handleEvents.resetInterface = resetInterface;

    let afterSearch = () => {
      if (lumine.config.get("search-panel.closeFindPanelAfterSearch")) {
        this.panel && this.panel.hide();
      }
    };

    let searchFinished = (results) => {
      afterSearch();
      updateInterfaceForResults(results);
    };

    const addModelHandlers = () => {
      this.modelSubscriptions.add(this.model.onDidClear(resetInterface));
      this.modelSubscriptions.add(this.model.onDidClearReplacementState(updateInterfaceForResults));
      this.modelSubscriptions.add(this.model.onDidStartSearching(updateInterfaceForSearching));
      this.modelSubscriptions.add(this.model.onDidNoopSearch(afterSearch));
      this.modelSubscriptions.add(this.model.onDidFinishSearching(searchFinished));
      this.modelSubscriptions.add(
        this.model.getFindOptions().onDidChange(this.updateOptionViews.bind(this)),
      );
      this.modelSubscriptions.add(
        this.model.getFindOptions().onDidChangeUseRegex(this.updateSyntaxHighlighting.bind(this)),
      );
    };
    this.handleEvents.addModelHandlers = addModelHandlers;
    addModelHandlers();

    this.element.addEventListener("focus", () => this.findEditor.element.focus());
    this.refs.closeButton.addEventListener("mousedown", (e) => e.preventDefault());
    this.refs.closeButton.addEventListener("click", () => this.panel && this.panel.hide());
    this.refs.regexOptionButton.addEventListener("click", () => this.toggleRegexOption());
    this.refs.caseOptionButton.addEventListener("click", () => this.toggleCaseOption());
    this.refs.wholeWordOptionButton.addEventListener("click", () => this.toggleWholeWordOption());
    this.refs.includeIgnoredNamesOptionButton.addEventListener("click", () =>
      this.toggleIncludeIgnoredNamesOption(),
    );
    this.refs.includeVcsIgnoredPathsOptionButton.addEventListener("click", () =>
      this.toggleIncludeVcsIgnoredPathsOption(),
    );
    this.refs.pcre2OptionButton.addEventListener("click", () => this.togglePCRE2Option());
    this.refs.replaceAllButton.addEventListener("click", () => this.replaceAll());
    this.refs.findAllButton.addEventListener("click", () => this.search());
    const clearDirectoryScope = () => {
      this.setDirectoryScope(null);
      this.pathsEditor.element.focus();
      this.pathsEditor.selectAll();
    };
    const { clearDirectoryScopeButton } = this.refs;
    clearDirectoryScopeButton.addEventListener("click", clearDirectoryScope);
    this.subscriptions.add(
      lumine.commands.add(clearDirectoryScopeButton, "core:confirm", (event) => {
        event.stopPropagation();
        clearDirectoryScope();
      }),
    );

    const focusCallback = () => (this.onlyRunIfChanged = false);
    window.addEventListener("focus", focusCallback);
    this.subscriptions.add(
      new Disposable(() => window.removeEventListener("focus", focusCallback)),
    );

    this.editorSubscriptions.add(
      this.findBuffer.onDidChange(() => this.updateReplaceAllButtonEnablement()),
      this.pathsBuffer.onDidChange(() => this.updateReplaceAllButtonEnablement()),
    );
    this.handleEventsForReplace();
  }

  handleEventsForReplace() {
    this.editorSubscriptions.add(
      this.replaceEditor.getBuffer().onDidChange(() => this.model.clearReplacementState()),
      this.replaceEditor.onDidStopChanging(() => {
        this.model.getFindOptions().set({ replacePattern: this.replaceEditor.getText() });
      }),
    );
    this.replacementsMade = 0;
    const addReplaceModelHandlers = () => {
      this.modelSubscriptions.add(
        this.model.onDidStartReplacing(() => {
          this.replacementsMade = 0;
          this.refs.replacmentInfoBlock.style.display = "";
          this.refs.replacementProgress.removeAttribute("value");
        }),
      );

      this.modelSubscriptions.add(
        this.model.onDidReplacePath(() => {
          this.replacementsMade++;
          this.refs.replacementProgress.value = this.replacementsMade / this.model.getPathCount();
          this.refs.replacmentInfo.textContent = `Replaced ${
            this.replacementsMade
          } of ${this.model.getPathCount()} ${pluralize(this.model.getPathCount(), "file")}`;
        }),
      );

      this.modelSubscriptions.add(
        this.model.onDidFinishReplacing((result) => this.onFinishedReplacing(result)),
      );
    };
    this.handleEventsForReplace.addReplaceModelHandlers = addReplaceModelHandlers;
    addReplaceModelHandlers();
  }

  focusNextElement(direction) {
    const scopeElement = this.directoryScope
      ? this.refs.clearDirectoryScopeButton
      : this.pathsEditor.element;
    const elements = [this.findEditor.element, this.replaceEditor.element, scopeElement];

    const hasFocus = (element) =>
      element.hasFocus?.() ?? element === element.ownerDocument.activeElement;
    let focusedIndex = elements.findIndex(hasFocus) + direction;
    if (focusedIndex >= elements.length) focusedIndex = 0;
    if (focusedIndex < 0) focusedIndex = elements.length - 1;

    elements[focusedIndex].focus();
    elements[focusedIndex].getModel?.().selectAll();
  }

  focusFindElement() {
    const activeEditor = lumine.workspace.getCenter().getActiveTextEditor();
    let selectedText = getSelectionText(activeEditor, { singleLine: true, automatic: true });
    if (selectedText && selectedText.indexOf("\n") < 0) {
      if (this.model.getFindOptions().useRegex) {
        selectedText = Util.escapeRegex(selectedText);
      }
      this.findEditor.setText(selectedText);
    }
    this.findEditor.getElement().focus();
    this.findEditor.selectAll();
  }

  confirm() {
    if (this.findEditor.getText().length === 0) {
      this.model.clear();
      return;
    }

    this.findHistoryCycler.store();
    this.replaceHistoryCycler.store();
    if (!this.directoryScope) this.pathsHistoryCycler.store();

    let searchPromise = this.search({
      onlyRunIfChanged: this.onlyRunIfChanged && !this.directoryScope,
    });
    this.onlyRunIfChanged = true;
    return searchPromise;
  }

  async search(options) {
    const model = this.model;
    if (this.destroyed || !model || model.destroyed) return;
    const generation = model.searchGeneration;
    const request = (this.searchRequest || 0) + 1;
    this.searchRequest = request;
    // We always want to set the options passed in, even if we dont end up doing the search
    if (options == null) {
      options = {};
    }
    model.getFindOptions().set(options);

    let findPattern = this.findEditor.getText();
    const pathQuery = this.getPathQuery();
    let replacePattern = this.replaceEditor.getText();

    let { onlyRunIfActive } = options;
    if ((onlyRunIfActive && !this.model.active) || !findPattern) return Promise.resolve();

    await this.showResultPane();

    if (
      this.destroyed ||
      this.model !== model ||
      model.destroyed ||
      model.searchGeneration !== generation ||
      this.searchRequest !== request
    )
      return;

    try {
      return await model.search(findPattern, pathQuery, replacePattern, options);
    } catch (e) {
      if (!this.destroyed && this.searchRequest === request) this.setErrorMessage(e.message);
    }
  }

  async replaceAll() {
    const model = this.model;
    if (!model || model.destroyed) return;
    if (model.inProgressSearchPromise || model.replacing) return;
    if (!model.matchCount) {
      lumine.notifications.beep();
      return;
    }

    const findPattern = model.getLastFindPattern();
    const currentPattern = this.findEditor.getText();
    if (findPattern && findPattern !== currentPattern) {
      await lumine.window.confirm({
        message: `The searched pattern '${findPattern}' was changed to '${currentPattern}'`,
        detail: `Please run the search with the new pattern '${currentPattern}' before running a replace-all`,
        buttons: ["OK"],
      });
      return;
    }

    const pathQuery = this.getPathQuery();
    if (model.lastPathQuery !== pathQuery) return;
    const replacePattern = this.replaceEditor.getText();
    const results = model.results;
    const regex = model.regex;
    const matchCount = model.matchCount;
    const pathCount = model.pathCount;
    const replacementPaths = model.getPaths();
    const optionKeys = [
      "useRegex",
      "wholeWord",
      "caseSensitive",
      "useCoreIgnoredNames",
      "excludeVcsIgnoredPaths",
    ];
    const findOptions = model.getFindOptions();
    const optionValues = optionKeys.map((key) => findOptions[key]);
    const projectPaths = lumine.project.getPaths();
    const request = (this.replaceRequest || 0) + 1;
    this.replaceRequest = request;
    const isCurrent = () =>
      this.model === model &&
      !model.destroyed &&
      this.replaceRequest === request &&
      model.results === results &&
      model.regex === regex &&
      model.matchCount === matchCount &&
      model.pathCount === pathCount &&
      optionKeys.every((key, index) => findOptions[key] === optionValues[index]) &&
      lumine.project.getPaths().length === projectPaths.length &&
      lumine.project.getPaths().every((value, index) => value === projectPaths[index]) &&
      this.findEditor.getText() === currentPattern &&
      this.getPathQuery() === pathQuery &&
      this.replaceEditor.getText() === replacePattern;
    await this.showResultPane();
    if (!isCurrent()) return;

    const message = `This will replace '${findPattern}' with '${replacePattern}' ${
      matchCount
    } ${pluralize(matchCount, "time")} in ${pathCount} ${pluralize(pathCount, "file")}`;
    const buttonChosen = await lumine.window.confirm({
      message: "Are you sure you want to replace all?",
      detail: message,
      buttons: ["OK", "Cancel"],
    });

    if (buttonChosen === 0 && isCurrent()) {
      this.clearMessages();
      return model.replace(replacePattern, replacementPaths);
    }
  }

  getPathQuery() {
    return this.directoryScope ?? this.pathsEditor.getText();
  }

  setDirectoryScope(scope) {
    if (scope === this.directoryScope) return;
    this.directoryScope = scope;
    this.searchRequest = (this.searchRequest || 0) + 1;
    this.replaceRequest = (this.replaceRequest || 0) + 1;
    const { pathsField, directoryScopeField, directoryScopeLabel } = this.refs;
    pathsField.hidden = Boolean(scope);
    directoryScopeField.hidden = !scope;
    if (scope) {
      const { rootPath, relativePath } = scope;
      const rootLabel = path.basename(rootPath) || rootPath;
      directoryScopeLabel.textContent = `Folder: ${path.join(rootLabel, relativePath)}`;
      directoryScopeLabel.title = path.join(rootPath, relativePath);
    }
    this.updateReplaceAllButtonEnablement();
  }

  showResultPane() {
    let options = { searchAllPanes: true };
    let openDirection = lumine.config.get("search-panel.projectSearchResultsPaneSplitDirection");
    if (openDirection !== "none") {
      options.split = openDirection;
    }
    return lumine.workspace.open(ResultsPaneView.URI, options);
  }

  onFinishedReplacing(results) {
    if (!results.replacedPathCount) lumine.notifications.beep();
    this.refs.replacmentInfoBlock.style.display = "none";
  }

  generateResultsMessage(results) {
    let message = Util.getSearchResultsMessage(results);
    if (results.replacedPathCount != null) {
      message = Util.getReplacementResultsMessage(results);
    }
    this.setInfoMessage(message);
  }

  clearMessages() {
    this.element.classList.remove("has-results", "has-no-results");
    this.setInfoMessage("Find in Project");
    this.refs.replacmentInfoBlock.style.display = "none";
  }

  setInfoMessage(infoMessage) {
    this.refs.descriptionLabel.innerHTML = infoMessage;
    this.refs.descriptionLabel.classList.remove("text-error");
  }

  setErrorMessage(errorMessage) {
    this.refs.descriptionLabel.textContent = errorMessage;
    this.refs.descriptionLabel.classList.add("text-error");
  }

  updateReplaceAllButtonEnablement(model = this.model) {
    const canReplace = Boolean(
      model?.matchCount &&
      !model.inProgressSearchPromise &&
      model.getLastFindPattern() === this.findEditor.getText() &&
      model.lastPathQuery === this.getPathQuery(),
    );
    if (canReplace === this.canReplaceResults) return;
    this.canReplaceResults = canReplace;
    lumine.commands.invalidateAvailability({ target: this.element });

    if (this.replaceTooltipSubscriptions) this.replaceTooltipSubscriptions.dispose();
    this.replaceTooltipSubscriptions = new CompositeDisposable();

    if (canReplace) {
      this.refs.replaceAllButton.classList.remove("disabled");
      this.replaceTooltipSubscriptions.add(
        lumine.tooltips.add(this.refs.replaceAllButton, {
          title: "Replace All",
          keyBindingCommand: "search-panel:project-replace-all",
          keyBindingTarget: this.replaceEditor.element,
        }),
      );
    } else {
      this.refs.replaceAllButton.classList.add("disabled");
      this.replaceTooltipSubscriptions.add(
        lumine.tooltips.add(this.refs.replaceAllButton, {
          title: "Replace All [run a search to enable]",
        }),
      );
    }
  }

  setSelectionAsFindPattern() {
    const editor = lumine.workspace.getCenter().getActivePaneItem();
    if (!editor?.getSelectedText) return false;
    try {
      let pattern = getSelectionText(editor) || getWordText(editor);
      if (this.model.getFindOptions().useRegex) pattern = Util.escapeRegex(pattern);
      if (!pattern) return false;
      this.findEditor.setText(pattern);
      this.findEditor.getElement().focus();
      this.findEditor.selectAll();
      return true;
    } catch (error) {
      reportQueryError(error, this);
      return false;
    }
  }

  setSelectionAsReplacePattern() {
    const editor = lumine.workspace.getCenter().getActivePaneItem();
    if (!editor?.getSelectedText) return false;
    try {
      const pattern = getSelectionText(editor) || getWordText(editor);
      if (!pattern) return false;
      this.replaceEditor.setText(pattern);
      this.replaceEditor.getElement().focus();
      this.replaceEditor.selectAll();
      return true;
    } catch (error) {
      reportQueryError(error, this);
      return false;
    }
  }

  updateOptionViews() {
    this.updateOptionButtons();
    this.updateOptionsLabel();
  }

  updateSyntaxHighlighting() {
    if (this.model.getFindOptions().useRegex) {
      this.findEditor.setGrammar(lumine.grammars.grammarForScopeName("source.regexp"));
      return this.replaceEditor.setGrammar(
        lumine.grammars.grammarForScopeName("source.regexp.replacement"),
      );
    } else {
      if (!lumine.grammars.assignLanguageMode(this.findEditor, "text.plain")) {
        lumine.grammars.assignLanguageMode(this.findEditor, null);
      }
      if (!lumine.grammars.assignLanguageMode(this.replaceEditor, "text.plain")) {
        return lumine.grammars.assignLanguageMode(this.replaceEditor, null);
      }
    }
  }

  updateOptionsLabel() {
    const label = [];

    if (this.model.getFindOptions().useRegex) {
      label.push("Regex");
    }

    if (this.model.getFindOptions().caseSensitive) {
      label.push("Case Sensitive");
    } else {
      label.push("Case Insensitive");
    }

    if (this.model.getFindOptions().wholeWord) {
      label.push("Whole Word");
    }

    if (!this.model.getFindOptions().useCoreIgnoredNames) {
      label.push("Ignored Names");
    }

    if (!this.model.getFindOptions().excludeVcsIgnoredPaths) {
      label.push("VCS-Ignored Files");
    }

    this.refs.optionsLabel.textContent = label.join(", ");
  }

  updateOptionButtons() {
    this.setOptionButtonState(this.refs.regexOptionButton, this.model.getFindOptions().useRegex);
    this.setOptionButtonState(
      this.refs.caseOptionButton,
      this.model.getFindOptions().caseSensitive,
    );
    this.setOptionButtonState(
      this.refs.wholeWordOptionButton,
      this.model.getFindOptions().wholeWord,
    );
    this.setOptionButtonState(
      this.refs.includeIgnoredNamesOptionButton,
      !this.model.getFindOptions().useCoreIgnoredNames,
    );
    this.setOptionButtonState(
      this.refs.includeVcsIgnoredPathsOptionButton,
      !this.model.getFindOptions().excludeVcsIgnoredPaths,
    );
    this.updateEngineOptionButtons();
  }

  updateEngineOptionButtons() {
    this.setOptionButtonState(
      this.refs.pcre2OptionButton,
      lumine.config.get("search-panel.enablePCRE2"),
    );
  }

  setOptionButtonState(optionButton, selected) {
    optionButton.setAttribute("aria-pressed", String(Boolean(selected)));
    if (selected) {
      optionButton.classList.add("selected");
    } else {
      optionButton.classList.remove("selected");
    }
  }

  toggleRegexOption() {
    this.search({
      onlyRunIfActive: true,
      useRegex: !this.model.getFindOptions().useRegex,
    });
  }

  toggleCaseOption() {
    this.search({
      onlyRunIfActive: true,
      caseSensitive: !this.model.getFindOptions().caseSensitive,
    });
  }

  toggleWholeWordOption() {
    this.search({
      onlyRunIfActive: true,
      wholeWord: !this.model.getFindOptions().wholeWord,
    });
  }

  toggleIncludeVcsIgnoredPathsOption() {
    this.search({
      onlyRunIfActive: true,
      excludeVcsIgnoredPaths: !this.model.getFindOptions().excludeVcsIgnoredPaths,
    });
  }

  toggleIncludeIgnoredNamesOption() {
    this.search({
      onlyRunIfActive: true,
      useCoreIgnoredNames: !this.model.getFindOptions().useCoreIgnoredNames,
    });
  }

  togglePCRE2Option() {
    const newValue = !lumine.config.get("search-panel.enablePCRE2");
    lumine.config.set("search-panel.enablePCRE2", newValue);
    this.updateEngineOptionButtons();
    return this.search({ onlyRunIfActive: true });
  }

  clear() {
    this.setDirectoryScope(null);
    this.findEditor.setText("");
    this.replaceEditor.setText("");
    this.pathsEditor.setText("");
  }
};
