const { CompositeDisposable, Emitter } = require("lumine");
const ResultsView = require("./results-view");
const { showIf, getSearchResultsMessage } = require("./util");
const RESULTS_PANE_URI = require("./results-pane-uri");
const etch = require("@lumine-code/etch");
const $ = etch.dom;

module.exports = class ResultsPaneView {
  constructor(projectFindView) {
    this.emitter = new Emitter();
    this.projectFindView = projectFindView;
    this.model = projectFindView.model;
    this.model.retainView(this);
    this.searchContextLineCountBefore = 0;
    this.searchContextLineCountAfter = 0;
    this.collapseNewResults = false;
    this.uri = RESULTS_PANE_URI;

    etch.initialize(this);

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
    // Read one snapshot at paint time. A fast scan can start, stream several
    // files and finish in the same turn without ever painting a busy state.
    const refresh = () => etch.update(this);
    this.modelSubscriptions.add(
      this.model.onDidAddResult(refresh),
      this.model.onDidSetResult(refresh),
      this.model.onDidRemoveResult(refresh),
      this.model.onDidStartSearching(refresh),
      this.model.onDidFinishSearching(refresh),
      this.model.onDidCancelSearching(refresh),
      this.model.onDidClearSearchState(refresh),
      this.model.onDidClearReplacementState(refresh),
    );
  }

  get searchResults() {
    return this.model.getResultsSummary();
  }

  setModel(model) {
    if (model === this.model) {
      return Promise.resolve();
    }

    this.modelSubscriptions.dispose();
    const previousModel = this.model;
    previousModel.releaseView(this);
    this.header = null;

    this.model = model;
    this.model.retainView(this);
    this.projectFindView.destroyResultsModel(previousModel);
    this.modelSubscriptions = new CompositeDisposable();
    this.subscribeToModel();

    const resultsViewUpdate = this.refs.resultsView.update({
      model,
      collapseNewResults: this.collapseNewResults,
    });
    const paneUpdate = etch.update(this);
    return Promise.all([resultsViewUpdate, paneUpdate]);
  }

  update() {}

  destroy() {
    if (this.destroyed) return this.destruction;
    this.destroyed = true;
    this.element.removeEventListener("focus", this.focusHandler);
    this.element.removeEventListener("click", this.clickHandler);
    this.model.releaseView(this);
    this.modelSubscriptions.dispose();
    this.subscriptions.dispose();
    this.projectFindView.destroyResultsModel(this.model);
    this.emitter.emit("did-destroy");
    this.emitter.dispose();
    return (this.destruction = etch.destroy(this));
  }

  render() {
    const results = this.searchResults;
    const { matchCount } = results;
    const loading = Boolean(this.model.inProgressSearchPromise);
    // Keep the header and its controls in sync with the held rows. Repeating
    // an empty search should not briefly expose a toolbar for nonexistent rows.
    if (!loading || matchCount) {
      const empty =
        !matchCount && !results.searchErrors?.length && this.model.getLastFindPattern() != null;
      this.header = {
        label:
          matchCount || results.searchErrors?.length || empty
            ? getSearchResultsMessage(results)
            : null,
        emptyPattern: empty ? results.findPattern : null,
        showContext: matchCount > 0,
      };
    }
    if (this.header?.emptyPattern != null && this.header.emptyPattern !== results.findPattern)
      this.header = null;
    const label = this.header?.label || "Project search results";
    const empty = this.header?.emptyPattern != null;

    return $.div(
      {
        tabIndex: -1,
        className: `preview-pane pane-item ${empty ? "no-results" : ""}`,
        attributes: { "data-scrollbar-kind": "panel", "aria-busy": String(loading) },
      },

      $.div(
        { className: "preview-header" },
        $.span({
          ref: "previewCount",
          className: "preview-count inline-block",
          innerHTML: label,
          title: this.header?.emptyPattern ?? label,
        }),

        $.div(
          { className: "preview-controls" },

          $.div(
            {
              ref: "contextControls",
              className: "context-controls",
              style: { display: this.header?.showContext ? "" : "none" },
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

        $.div({
          ref: "progress",
          className: "loading loading-spinner-tiny inline-block",
          attributes: { role: "status", "aria-label": "Searching" },
          style: showIf(loading),
        }),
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
          style: showIf(empty),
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
