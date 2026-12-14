const { CompositeDisposable, Emitter } = require("lumine");
const ResultsView = require("./results-view");
const { showIf, getSearchResultsMessage, escapeHtml } = require("./util");
const RESULTS_PANE_URI = require("./results-pane-uri");
const etch = require("@lumine-code/etch");
const $ = etch.dom;

module.exports = class ResultsPaneView {
  constructor(projectFindView) {
    this.emitter = new Emitter();
    this.projectFindView = projectFindView;
    this.model = projectFindView.model;
    this.model.retainView(this);
    this.isLoading = false;
    this.searchErrors = [];
    this.searchResults = null;
    this.searchingIsSlow = false;
    this.numberOfPathsSearched = 0;
    this.searchContextLineCountBefore = 0;
    this.searchContextLineCountAfter = 0;
    this.collapseNewResults = false;
    this.uri = RESULTS_PANE_URI;

    etch.initialize(this);

    this.onFinishedSearching(this.model.getResultsSummary());
    this.focusHandler = this.focused.bind(this);
    this.element.addEventListener("focus", this.focusHandler);
    this.clickHandler = (event) => {
      switch (event.target.closest?.("button")) {
        case this.refs.collapseAll:
          this.collapseAllResults();
          break;
        case this.refs.expandAll:
          this.expandAllResults();
          break;
        case this.refs.decrementLeadingContextLines:
          this.decrementLeadingContextLines();
          break;
        case this.refs.toggleLeadingContextLines:
          this.toggleLeadingContextLines();
          break;
        case this.refs.incrementLeadingContextLines:
          this.incrementLeadingContextLines();
          break;
        case this.refs.decrementTrailingContextLines:
          this.decrementTrailingContextLines();
          break;
        case this.refs.toggleTrailingContextLines:
          this.toggleTrailingContextLines();
          break;
        case this.refs.incrementTrailingContextLines:
          this.incrementTrailingContextLines();
          break;
        case this.refs.sortByFile:
          this.sortByFile();
          break;
        case this.refs.dontOverrideTab:
          this.dontOverrideTab();
          break;
      }
    };
    this.element.addEventListener("click", this.clickHandler);

    this.modelSubscriptions = new CompositeDisposable();
    this.subscribeToModel();
    this.subscriptions = new CompositeDisposable(
      lumine.config.observe(
        "search-panel.searchContextLineCountBefore",
        this.searchContextLineCountChanged.bind(this),
      ),
      lumine.config.observe(
        "search-panel.searchContextLineCountAfter",
        this.searchContextLineCountChanged.bind(this),
      ),
    );
  }

  subscribeToModel() {
    const refreshTotals = () => {
      // The completed-search summary is a snapshot. Later per-file updates
      // can also change the empty state and the visibility of the controls.
      if (this.isLoading) return;
      this.searchResults = this.model.getResultsSummary();
      etch.update(this);
    };
    this.modelSubscriptions.add(
      this.model.onDidAddResult(refreshTotals),
      this.model.onDidSetResult(refreshTotals),
      this.model.onDidRemoveResult(refreshTotals),
      this.model.onDidStartSearching(this.onSearch.bind(this)),
      this.model.onDidFinishSearching(this.onFinishedSearching.bind(this)),
      this.model.onDidClear(this.onCleared.bind(this)),
      this.model.onDidClearReplacementState(this.onReplacementStateCleared.bind(this)),
      this.model.onDidSearchPaths(this.onPathsSearched.bind(this)),
      this.model.onDidErrorForPath((error) => this.appendError(error.message)),
    );
  }

  setModel(model) {
    if (model === this.model) {
      return Promise.resolve();
    }

    this.modelSubscriptions.dispose();
    const previousModel = this.model;
    previousModel.releaseView(this);
    this.currentSearchId = (this.currentSearchId || 0) + 1;
    if (this.searchingSlowTimeout) {
      clearTimeout(this.searchingSlowTimeout);
      this.searchingSlowTimeout = null;
    }
    this.isLoading = false;

    this.model = model;
    this.model.retainView(this);
    this.projectFindView.destroyResultsModel(previousModel);
    this.modelSubscriptions = new CompositeDisposable();
    this.subscribeToModel();

    const resultsViewUpdate = this.refs.resultsView.update({
      model,
      collapseNewResults: this.collapseNewResults,
    });
    const paneUpdate = this.onFinishedSearching(model.getResultsSummary());
    return Promise.all([resultsViewUpdate, paneUpdate]);
  }

  update() {}

  destroy() {
    if (this.destroyed) return this.destruction;
    this.destroyed = true;
    this.currentSearchId = (this.currentSearchId || 0) + 1;
    this.element.removeEventListener("focus", this.focusHandler);
    this.element.removeEventListener("click", this.clickHandler);
    if (this.searchingSlowTimeout) {
      clearTimeout(this.searchingSlowTimeout);
      this.searchingSlowTimeout = null;
    }
    this.model.releaseView(this);
    this.modelSubscriptions.dispose();
    this.subscriptions.dispose();
    this.projectFindView.destroyResultsModel(this.model);
    this.emitter.emit("did-destroy");
    this.emitter.dispose();
    return (this.destruction = etch.destroy(this));
  }

  render() {
    const matchCount = this.searchResults && this.searchResults.matchCount;

    return $.div(
      {
        tabIndex: -1,
        className: `preview-pane pane-item ${matchCount === 0 ? "no-results" : ""}`,
        attributes: { "data-scrollbar-kind": "panel" },
      },

      $.div(
        { className: "preview-header" },
        $.span({
          ref: "previewCount",
          className: "preview-count inline-block",
          innerHTML: this.isLoading
            ? "Searching..."
            : getSearchResultsMessage(this.searchResults) || "Project search results",
        }),

        $.div(
          { className: "preview-controls" },

          $.div(
            {
              ref: "contextControls",
              className: "context-controls",
              style: { display: this.isLoading || matchCount > 0 ? "" : "none" },
            },

            this.searchContextLineCountBefore > 0
              ? $.div(
                  { className: "btn-group" },
                  $.button(
                    {
                      ref: "decrementLeadingContextLines",
                      type: "button",
                      attributes: { "aria-label": "Show fewer preceding lines" },
                      className:
                        "btn native-key-bindings" +
                        (this.model && this.model.getFindOptions().leadingContextLineCount === 0
                          ? " disabled"
                          : ""),
                    },
                    "-",
                  ),
                  $.button(
                    {
                      ref: "toggleLeadingContextLines",
                      type: "button",
                      className: "btn native-key-bindings",
                      attributes: { "aria-label": "Toggle preceding lines" },
                    },
                    $.svg({
                      className: "icon",
                      attributes: { "aria-hidden": "true" },
                      innerHTML: '<use xlink:href="#search-panel-context-lines-before" />',
                    }),
                  ),
                  $.button(
                    {
                      ref: "incrementLeadingContextLines",
                      type: "button",
                      attributes: { "aria-label": "Show more preceding lines" },
                      className:
                        "btn native-key-bindings" +
                        (this.model &&
                        this.model.getFindOptions().leadingContextLineCount >=
                          this.searchContextLineCountBefore
                          ? " disabled"
                          : ""),
                    },
                    "+",
                  ),
                )
              : null,

            this.searchContextLineCountAfter > 0
              ? $.div(
                  { className: "btn-group" },
                  $.button(
                    {
                      ref: "decrementTrailingContextLines",
                      type: "button",
                      attributes: { "aria-label": "Show fewer following lines" },
                      className:
                        "btn native-key-bindings" +
                        (this.model && this.model.getFindOptions().trailingContextLineCount === 0
                          ? " disabled"
                          : ""),
                    },
                    "-",
                  ),
                  $.button(
                    {
                      ref: "toggleTrailingContextLines",
                      type: "button",
                      className: "btn native-key-bindings",
                      attributes: { "aria-label": "Toggle following lines" },
                    },
                    $.svg({
                      className: "icon",
                      attributes: { "aria-hidden": "true" },
                      innerHTML: '<use xlink:href="#search-panel-context-lines-after" />',
                    }),
                  ),
                  $.button(
                    {
                      ref: "incrementTrailingContextLines",
                      type: "button",
                      attributes: { "aria-label": "Show more following lines" },
                      className:
                        "btn native-key-bindings" +
                        (this.model.getFindOptions().trailingContextLineCount >=
                        this.searchContextLineCountAfter
                          ? " disabled"
                          : ""),
                    },
                    "+",
                  ),
                )
              : null,
          ),

          $.div(
            { className: "btn-group" },
            $.button(
              {
                ref: "collapseAll",
                className: "btn" + (this.collapseNewResults ? " selected" : ""),
              },
              "Collapse All",
            ),
            $.button(
              {
                ref: "expandAll",
                className: "btn" + (!this.collapseNewResults ? " selected" : ""),
              },
              "Expand All",
            ),
          ),
          $.div(
            { className: "block" },
            $.button(
              {
                ref: "sortByFile",
                className: "btn",
              },
              "Sort by File",
            ),
          ),
          $.div(
            { className: "block" },
            $.button(
              {
                ref: "dontOverrideTab",
                className: "btn",
              },
              "Don't override this tab",
            ),
          ),
        ),

        $.div(
          { className: "inline-block", style: showIf(this.isLoading) },
          $.div({ className: "loading loading-spinner-tiny inline-block" }),

          $.div(
            {
              className: "inline-block",
              style: showIf(this.isLoading && this.searchingIsSlow),
            },

            $.span({}, this.getSearchProgressText()),
          ),
        ),
      ),

      $.ul(
        {
          ref: "errorList",
          className: "error-list list-group padded",
          style: showIf(this.searchErrors.length > 0),
        },

        this.searchErrors.map((message) => $.li({ className: "text-error" }, escapeHtml(message))),
      ),

      etch.dom(ResultsView, {
        ref: "resultsView",
        model: this.model,
        paneItem: this,
        collapseNewResults: this.collapseNewResults,
      }),

      $.ul(
        {
          className: "centered background-message no-results-overlay",
          style: showIf(matchCount === 0),
        },
        $.li({}, "No Results"),
      ),
    );
  }

  canCopy() {
    return false;
  }

  getSingletonKey() {
    return this.getURI();
  }

  onDidDestroy(callback) {
    return this.emitter.on("did-destroy", callback);
  }

  onDidChangeURI(callback) {
    return this.emitter.on("did-change-uri", callback);
  }

  isDestroyed() {
    return !!this.destroyed;
  }

  getTitle() {
    return "Project Find Results";
  }

  getIconName() {
    return "search";
  }

  getURI() {
    return this.uri;
  }

  focused() {
    this.refs.resultsView.element.focus();
  }

  appendError(message) {
    this.searchErrors.push(message);
    etch.update(this);
  }

  onSearch(searchPromise) {
    this.isLoading = true;
    this.searchingIsSlow = false;
    this.numberOfPathsSearched = 0;

    // Track current search to ignore stopLoading from cancelled searches
    const searchId = (this.currentSearchId = (this.currentSearchId || 0) + 1);

    // Clear any existing timeout from previous search
    if (this.searchingSlowTimeout) {
      clearTimeout(this.searchingSlowTimeout);
    }

    this.searchingSlowTimeout = setTimeout(() => {
      if (this.currentSearchId === searchId) {
        this.searchingIsSlow = true;
        etch.update(this);
      }
    }, 500);

    etch.update(this);

    let stopLoading = () => {
      // Only stop loading if this is still the current search
      if (this.currentSearchId !== searchId) {
        return;
      }
      this.isLoading = false;
      if (this.searchingSlowTimeout) {
        clearTimeout(this.searchingSlowTimeout);
        this.searchingSlowTimeout = null;
      }
      etch.update(this);
    };
    return searchPromise.then(stopLoading, stopLoading);
  }

  onPathsSearched(numberOfPathsSearched) {
    this.numberOfPathsSearched = numberOfPathsSearched;
    etch.update(this);
  }

  getSearchProgressText() {
    const fileCount = this.model.getPathCount();
    const matchCount = this.model.getMatchCount();
    return `${fileCount} files with ${matchCount} matches`;
  }

  onFinishedSearching(results) {
    this.searchResults = results;
    if (results.searchErrors || results.replacementErrors) {
      this.searchErrors = (results.replacementErrors || [])
        .map((e) => e.message)
        .concat((results.searchErrors || []).map((e) => e.message));
    } else {
      this.searchErrors = [];
    }
    return etch.update(this);
  }

  onReplacementStateCleared(results) {
    this.searchResults = results;
    this.searchErrors = [];
    etch.update(this);
  }

  onCleared() {
    this.isLoading = false;
    this.searchErrors = [];
    this.searchResults = {};
    this.searchingIsSlow = false;
    this.numberOfPathsSearched = 0;
    etch.update(this);
  }

  collapseAllResults() {
    this.collapseNewResults = true;
    this.refs.resultsView.setCollapseNewResults(true);
    this.refs.resultsView.collapseAllResults();
    this.refs.resultsView.element.focus();
    etch.update(this);
  }

  expandAllResults() {
    this.collapseNewResults = false;
    this.refs.resultsView.setCollapseNewResults(false);
    this.refs.resultsView.expandAllResults();
    this.refs.resultsView.element.focus();
    etch.update(this);
  }

  decrementLeadingContextLines() {
    this.refs.resultsView.decrementLeadingContextLines();
    etch.update(this);
  }

  toggleLeadingContextLines() {
    this.refs.resultsView.toggleLeadingContextLines();
    etch.update(this);
  }

  incrementLeadingContextLines() {
    this.refs.resultsView.incrementLeadingContextLines();
    etch.update(this);
  }

  decrementTrailingContextLines() {
    this.refs.resultsView.decrementTrailingContextLines();
    etch.update(this);
  }

  toggleTrailingContextLines() {
    this.refs.resultsView.toggleTrailingContextLines();
    etch.update(this);
  }

  incrementTrailingContextLines() {
    this.refs.resultsView.incrementTrailingContextLines();
    etch.update(this);
  }

  searchContextLineCountChanged() {
    this.searchContextLineCountBefore = lumine.config.get(
      "search-panel.searchContextLineCountBefore",
    );
    this.searchContextLineCountAfter = lumine.config.get(
      "search-panel.searchContextLineCountAfter",
    );
    // update the visible line count in the find options to not exceed the maximum available lines
    let findOptionsChanged = false;
    if (this.searchContextLineCountBefore < this.model.getFindOptions().leadingContextLineCount) {
      this.model.getFindOptions().leadingContextLineCount = this.searchContextLineCountBefore;
      findOptionsChanged = true;
    }
    if (this.searchContextLineCountAfter < this.model.getFindOptions().trailingContextLineCount) {
      this.model.getFindOptions().trailingContextLineCount = this.searchContextLineCountAfter;
      findOptionsChanged = true;
    }
    etch.update(this);
    if (findOptionsChanged) {
      this.refs.resultsView.contextLinesChanged();
    }
  }

  sortByFile() {
    this.refs.resultsView.sortByFile();
    this.refs.resultsView.element.focus();
  }

  get separatePane() {
    return this.uri !== RESULTS_PANE_URI;
  }

  setPinned(pinned) {
    const oldURI = this.uri;
    this.uri = pinned
      ? `${RESULTS_PANE_URI}/${require("node:crypto").randomUUID()}`
      : RESULTS_PANE_URI;
    this.refs.dontOverrideTab.classList.toggle("selected", pinned);
    this.emitter.emit("did-change-uri", { oldURI, newURI: this.uri });
  }

  async dontOverrideTab() {
    const view = this.projectFindView;
    if (this.destroyed || view.destroyed || this.changingPin) return;
    this.changingPin = true;
    try {
      if (!this.separatePane) {
        view.preserveResults();
        this.setPinned(true);
        return;
      }

      const workspace = lumine.workspace;
      const existing = workspace.getPaneItemForURI(RESULTS_PANE_URI);
      if (!existing) {
        const update = this.setModel(view.model);
        this.setPinned(false);
        return await update;
      }

      // Listeners may veto the close, pin the current results or unload this
      // generation. Never reopen the object that used to own the shared URI.
      const current = () =>
        !view.destroyed && workspace.getPaneItemForURI(RESULTS_PANE_URI) === existing;
      const pane = workspace.paneForItem(this);
      if (pane) {
        if (!(await pane.destroyItem(this, true, { canDestroy: current }))) return;
      } else {
        await this.destroy();
      }
      if (current()) return workspace.open(existing);
    } finally {
      this.changingPin = false;
    }
  }
};

module.exports.URI = RESULTS_PANE_URI;
