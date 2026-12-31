const { TextEditor, CompositeDisposable } = require("lumine");
const Util = require("./util");
const { reportQueryError } = require("./selection-query");
const { pluralize } = require("./helpers");
const etch = require("@lumine-code/etch");
const $ = etch.dom;
const buttonOptions = ["useRegex", "caseSensitive", "inCurrentSelection", "wholeWord"];

module.exports = class FindView {
  constructor(
    target,
    {
      findBuffer,
      replaceBuffer,
      findHistoryCycler,
      replaceHistoryCycler,
      window = lumine.workspace.getMainWindow(),
    } = {},
  ) {
    this.target = target;
    this.targetRevision = 0;
    this.window = window;
    this.findBuffer = findBuffer;
    this.replaceBuffer = replaceBuffer;
    this.findHistoryCycler = findHistoryCycler;
    this.replaceHistoryCycler = replaceHistoryCycler;
    this.subscriptions = new CompositeDisposable();

    etch.initialize(this);

    this.subscriptions.add(
      lumine.textEditors.add(this.refs.findEditor, { role: "input" }),
      lumine.textEditors.add(this.refs.replaceEditor, { role: "input" }),
    );

    this.subscriptions.add(
      this.findHistoryCycler.addEditorElement(this.findEditor.getElement()),
      this.replaceHistoryCycler.addEditorElement(this.replaceEditor.getElement()),
    );
    this.handleEvents();
    this.subscribeToTarget();
    this.clearMessage();
    this.updateOptionViews();
    this.updateSyntaxHighlighting();
    this.updateFindEnablement();
    this.updateReplaceEnablement();
    this.createWrapIcon();
  }

  update() {}

  render() {
    return $.div(
      { tabIndex: -1, className: "search-panel search-panel-editor" },
      $.header(
        { className: "header" },
        $.button(
          {
            ref: "closeButton",
            type: "button",
            className: "header-item close-button pull-right native-key-bindings",
            attributes: { "aria-label": "Close find panel" },
          },
          $.i({
            className: "icon icon-x",
            attributes: { "aria-hidden": "true" },
          }),
        ),

        $.span({ ref: "descriptionLabel", className: "header-item description" }),

        $.span(
          { className: "header-item options-label pull-right" },
          $.span({ className: "options-prefix" }, "Finding with Options: "),
          $.span({ ref: "optionsLabel", className: "options" }),
          $.span({
            className: "search-progress",
            attributes: { role: "status", "aria-label": "Searching" },
          }),
          $.span(
            { className: "btn-group btn-toggle btn-group-options" },
            $.button(
              {
                ref: "regexOptionButton",
                type: "button",
                className: "btn native-key-bindings",
                attributes: { "aria-label": "Use Regex" },
              },
              $.svg({
                className: "icon",
                attributes: { "aria-hidden": "true" },
                innerHTML: '<use href="#search-panel-icon-regex" />',
              }),
            ),

            $.button(
              {
                ref: "caseOptionButton",
                type: "button",
                className: "btn native-key-bindings",
                attributes: { "aria-label": "Match Case" },
              },
              $.svg({
                className: "icon",
                attributes: { "aria-hidden": "true" },
                innerHTML: '<use href="#search-panel-icon-case" />',
              }),
            ),

            $.button(
              {
                ref: "selectionOptionButton",
                type: "button",
                className: "btn option-selection native-key-bindings",
                attributes: { "aria-label": "Only In Selection" },
              },
              $.svg({
                className: "icon",
                attributes: { "aria-hidden": "true" },
                innerHTML: '<use href="#search-panel-icon-selection" />',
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
                innerHTML: '<use href="#search-panel-icon-word" />',
              }),
            ),
          ),
        ),
      ),

      $.section(
        { className: "input-block find-container" },
        $.div(
          {
            className: "input-block-item input-block-item--flex editor-container",
          },
          $(TextEditor, {
            ref: "findEditor",
            mini: true,
            placeholderText: "Find in current buffer",
            buffer: this.findBuffer,
          }),

          $.div(
            { className: "find-meta-container" },
            $.span({
              ref: "resultCounter",
              className: "text-subtle result-counter",
            }),
          ),
        ),

        $.div(
          { className: "input-block-item" },
          $.div(
            { className: "btn-group btn-group-find" },
            $.button({ ref: "nextButton", className: "btn btn-next" }, "Find"),
          ),

          $.div(
            { className: "btn-group btn-group-find-all" },
            $.button({ ref: "findAllButton", className: "btn btn-all" }, "Find All"),
          ),
        ),
      ),

      $.section(
        { className: "input-block replace-container" },
        $.div(
          {
            className: "input-block-item input-block-item--flex editor-container",
          },
          $(TextEditor, {
            ref: "replaceEditor",
            mini: true,
            placeholderText: "Replace in current buffer",
            buffer: this.replaceBuffer,
          }),
        ),

        $.div(
          { className: "input-block-item" },
          $.div(
            { className: "btn-group btn-group-replace" },
            $.button({ ref: "replaceNextButton", className: "btn btn-next" }, "Replace"),
          ),

          $.div(
            { className: "btn-group btn-group-replace-all" },
            $.button({ ref: "replaceAllButton", className: "btn btn-all" }, "Replace All"),
          ),
        ),
      ),

      $.svg({
        style: { display: "none" },
        innerHTML: `
          <symbol id="search-panel-icon-regex" viewBox="0 0 20 16" stroke="none" fill-rule="evenodd">
            <rect x="3" y="10" width="3" height="3" rx="1"></rect>
            <rect x="12" y="3" width="2" height="9" rx="1"></rect>
            <rect transform="translate(13.000000, 7.500000) rotate(60.000000) translate(-13.000000, -7.500000) " x="12" y="3" width="2" height="9" rx="1"></rect>
            <rect transform="translate(13.000000, 7.500000) rotate(-60.000000) translate(-13.000000, -7.500000) " x="12" y="3" width="2" height="9" rx="1"></rect>
          </symbol>

          <symbol id="search-panel-icon-case" viewBox="0 0 20 16" stroke="none" fill-rule="evenodd">
            <path d="M10.919,13 L9.463,13 C9.29966585,13 9.16550052,12.9591671 9.0605,12.8775 C8.95549947,12.7958329 8.8796669,12.6943339 8.833,12.573 L8.077,10.508 L3.884,10.508 L3.128,12.573 C3.09066648,12.6803339 3.01716722,12.7783329 2.9075,12.867 C2.79783279,12.9556671 2.66366746,13 2.505,13 L1.042,13 L5.018,2.878 L6.943,2.878 L10.919,13 Z M4.367,9.178 L7.594,9.178 L6.362,5.811 C6.30599972,5.66166592 6.24416701,5.48550102 6.1765,5.2825 C6.108833,5.07949898 6.04233366,4.85900119 5.977,4.621 C5.91166634,4.85900119 5.84750032,5.08066564 5.7845,5.286 C5.72149969,5.49133436 5.65966697,5.67099923 5.599,5.825 L4.367,9.178 Z M18.892,13 L18.115,13 C17.9516658,13 17.8233338,12.9755002 17.73,12.9265 C17.6366662,12.8774998 17.5666669,12.7783341 17.52,12.629 L17.366,12.118 C17.1839991,12.2813341 17.0055009,12.4248327 16.8305,12.5485 C16.6554991,12.6721673 16.4746676,12.7759996 16.288,12.86 C16.1013324,12.9440004 15.903001,13.0069998 15.693,13.049 C15.4829989,13.0910002 15.2496679,13.112 14.993,13.112 C14.6896651,13.112 14.4096679,13.0711671 14.153,12.9895 C13.896332,12.9078329 13.6758342,12.7853342 13.4915,12.622 C13.3071657,12.4586658 13.1636672,12.2556679 13.061,12.013 C12.9583328,11.7703321 12.907,11.4880016 12.907,11.166 C12.907,10.895332 12.9781659,10.628168 13.1205,10.3645 C13.262834,10.100832 13.499665,9.8628344 13.831,9.6505 C14.162335,9.43816561 14.6033306,9.2620007 15.154,9.122 C15.7046694,8.9819993 16.3883292,8.90266676 17.205,8.884 L17.205,8.464 C17.205,7.98333093 17.103501,7.62750116 16.9005,7.3965 C16.697499,7.16549885 16.4023352,7.05 16.015,7.05 C15.7349986,7.05 15.5016676,7.08266634 15.315,7.148 C15.1283324,7.21333366 14.9661673,7.28683292 14.8285,7.3685 C14.6908326,7.45016707 14.5636672,7.52366634 14.447,7.589 C14.3303327,7.65433366 14.2020007,7.687 14.062,7.687 C13.9453327,7.687 13.8450004,7.65666697 13.761,7.596 C13.6769996,7.53533303 13.6093336,7.46066711 13.558,7.372 L13.243,6.819 C14.0690041,6.06299622 15.0653275,5.685 16.232,5.685 C16.6520021,5.685 17.0264983,5.75383264 17.3555,5.8915 C17.6845016,6.02916736 17.9633322,6.22049877 18.192,6.4655 C18.4206678,6.71050122 18.5944994,7.00333163 18.7135,7.344 C18.8325006,7.68466837 18.892,8.05799797 18.892,8.464 L18.892,13 Z M15.532,11.922 C15.7093342,11.922 15.8726659,11.9056668 16.022,11.873 C16.1713341,11.8403332 16.3124993,11.7913337 16.4455,11.726 C16.5785006,11.6606663 16.7068327,11.5801671 16.8305,11.4845 C16.9541673,11.3888329 17.0789993,11.2756673 17.205,11.145 L17.205,9.934 C16.7009975,9.95733345 16.279835,10.0004997 15.9415,10.0635 C15.603165,10.1265003 15.3313343,10.2069995 15.126,10.305 C14.9206656,10.4030005 14.7748337,10.5173327 14.6885,10.648 C14.6021662,10.7786673 14.559,10.9209992 14.559,11.075 C14.559,11.3783349 14.6488324,11.5953327 14.8285,11.726 C15.0081675,11.8566673 15.2426652,11.922 15.532,11.922 L15.532,11.922 Z"></path>
          </symbol>

          <symbol id="search-panel-icon-selection" viewBox="0 0 20 16" stroke="none" fill-rule="evenodd">
            <rect opacity="0.6" x="17" y="9" width="2" height="4"></rect>
            <rect opacity="0.6" x="14" y="9" width="2" height="4"></rect>
            <rect opacity="0.6" x="1" y="3" width="2" height="4"></rect>
            <rect x="1" y="9" width="11" height="4"></rect>
            <rect x="5" y="3" width="14" height="4"></rect>
          </symbol>

          <symbol id="search-panel-icon-word" viewBox="0 0 20 16" stroke="none" fill-rule="evenodd">
            <rect opacity="0.6" x="1" y="3" width="2" height="6"></rect>
            <rect opacity="0.6" x="17" y="3" width="2" height="6"></rect>
            <rect x="6" y="3" width="2" height="6"></rect>
            <rect x="12" y="3" width="2" height="6"></rect>
            <rect x="9" y="3" width="2" height="6"></rect>
            <path d="M4.5,13 L15.5,13 L16,13 L16,12 L15.5,12 L4.5,12 L4,12 L4,13 L4.5,13 L4.5,13 Z"></path>
            <path d="M4,10.5 L4,12.5 L4,13 L5,13 L5,12.5 L5,10.5 L5,10 L4,10 L4,10.5 L4,10.5 Z"></path>
            <path d="M15,10.5 L15,12.5 L15,13 L16,13 L16,12.5 L16,10.5 L16,10 L15,10 L15,10.5 L15,10.5 Z"></path>
          </symbol>

          <symbol id="search-panel-context-lines-before" viewBox="0 0 20 16" stroke="none" fill-rule="evenodd">
            <rect opacity="0.6" x="2" y="11" width="16" height="2"></rect>
            <rect x="2" y="7" width="10" height="2"></rect>
            <rect x="2" y="3" width="10" height="2"></rect>
          </symbol>

          <symbol id="search-panel-context-lines-after" viewBox="0 0 20 16" stroke="none" fill-rule="evenodd">
            <rect x="2" y="11" width="10" height="2"></rect>
            <rect x="2" y="7" width="10" height="2"></rect>
            <rect opacity="0.6" x="2" y="3" width="16" height="2"></rect>
          </symbol>

          <symbol id="search-panel-icon-pcre2" viewBox="0 0 20 16" stroke="none" fill-rule="evenodd">
            <circle cx="4" cy="10" r="1.5"></circle>
            <rect x="7" y="4" width="2" height="8" rx="1"></rect>
            <rect x="7" y="4" width="2" height="8" rx="1" transform="rotate(45 8 8)"></rect>
            <rect x="7" y="4" width="2" height="8" rx="1" transform="rotate(-45 8 8)"></rect>
            <text x="13" y="12" font-size="8" font-weight="bold" font-family="sans-serif">2</text>
          </symbol>

          <symbol id="search-panel-icon-include-ignored" viewBox="0 0 20 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="M1.5,8 C3.5,5 6.4,3.5 10,3.5 C13.6,3.5 16.5,5 18.5,8 C16.5,11 13.6,12.5 10,12.5 C6.4,12.5 3.5,11 1.5,8 Z"></path>
            <circle cx="10" cy="8" r="2" fill="currentColor" stroke="none"></circle>
          </symbol>
        `,
      }),
    );
  }

  get findEditor() {
    return this.refs.findEditor;
  }

  get replaceEditor() {
    return this.refs.replaceEditor;
  }

  destroy() {
    if (this.destroyed) return this.destruction;
    this.destroyed = true;
    this.regexPreparation?.dispose();
    this.cancelLiveSearch();
    if (this.subscriptions) this.subscriptions.dispose();
    if (this.targetSubscriptions) this.targetSubscriptions.dispose();
    if (this.tooltipSubscriptions) this.tooltipSubscriptions.dispose();
    this.findTooltipSubscriptions?.dispose();
    this.replaceTooltipSubscriptions?.dispose();
    clearTimeout(this.wrapTimeout);
    this.wrapIcon?.remove();
    return (this.destruction = etch.destroy(this));
  }

  // Subscribe to the active SearchTarget's result events. Kept separate from the
  // main subscriptions so the target can be swapped (e.g. when the active pane
  // item changes from a text editor to a search.adapter view) without tearing
  // down the rest of the view.
  subscribeToTarget() {
    if (this.targetSubscriptions) this.targetSubscriptions.dispose();
    this.targetSubscriptions = new CompositeDisposable(
      this.target.onDidUpdate(this.markersUpdated.bind(this)),
      this.target.onDidError(this.findError.bind(this)),
      this.target.onDidChangeCurrentResult(this.updateResultCounter.bind(this)),
    );
  }

  // Switch the view to a different SearchTarget and refresh the result UI.
  setTarget(target) {
    // The editor target is shared by all tabs in this window. A delayed
    // operation must not focus or navigate the next tab through that object.
    this.targetRevision++;
    const resume = this.liveFrame?.pending || this.waitForIdle || this.liveDraft?.preparing;
    this.cancelLiveSearch();
    if (this.target !== target) {
      this.target = target;
      this.subscribeToTarget();
      this.prepareRegex();
      this.updateResultsUi(this.target.getResultCount());
    }
    if (resume && this.panel?.isVisible()) this.queueLiveSearch(true);
  }

  setPanel(panel, isOtherPanelVisible) {
    this.panel = panel;
    this.isOtherPanelVisible = isOtherPanelVisible;
    this.subscriptions.add(
      this.panel.onDidChangeVisible((visible) => {
        if (visible) {
          this.didShow();
          if (this.findBuffer.getLength() && !this.currentPattern()) this.queueLiveSearch(true);
        } else {
          this.cancelLiveSearch();
          this.didHide();
        }
      }),
    );
  }

  didShow() {
    this.prepareRegex();
    // A workspace class change triggers scrollport discovery across every
    // mounted pane. This flag only controls editor result decorations.
    this.window.getElement()?.toggleAttribute("data-find-visible", true);
    if (this.tooltipSubscriptions) return;

    this.tooltipSubscriptions = new CompositeDisposable(
      lumine.tooltips.add(this.refs.closeButton, {
        title: 'Close Panel <span class="keystroke">Esc</span>',
        html: true,
      }),
      lumine.tooltips.add(this.refs.regexOptionButton, {
        title: "Use Regex",
        keyBindingCommand: "search-panel:toggle-regex-option",
        keyBindingTarget: this.findEditor.element,
      }),
      lumine.tooltips.add(this.refs.caseOptionButton, {
        title: "Match Case",
        keyBindingCommand: "search-panel:toggle-case-option",
        keyBindingTarget: this.findEditor.element,
      }),
      lumine.tooltips.add(this.refs.selectionOptionButton, {
        title: "Only In Selection",
        keyBindingCommand: "search-panel:toggle-selection-option",
        keyBindingTarget: this.findEditor.element,
      }),
      lumine.tooltips.add(this.refs.wholeWordOptionButton, {
        title: "Whole Word",
        keyBindingCommand: "search-panel:toggle-whole-word-option",
        keyBindingTarget: this.findEditor.element,
      }),
    );
  }

  didHide() {
    this.regexPreparation?.dispose();
    this.regexPreparation = null;
    // A pending navigation must not restore focus after the panel has closed.
    this.targetRevision++;
    this.hideAllTooltips();
    Util.didHideSearchPanel(this, this.window.getElement());
  }

  hideAllTooltips() {
    this.tooltipSubscriptions.dispose();
    this.tooltipSubscriptions = null;
  }

  handleEvents() {
    this.subscriptions.add(
      this.findBuffer.onDidChange(() => {
        this.targetRevision++;
        this.retireDraft();
        const visible = this.panel?.isVisible();
        const length = this.findBuffer.getLength();
        // Keep the most recent successful result and its labelled count
        // together until we have the next draft. Retire short queries and
        // pending or failed results immediately.
        if (
          !visible ||
          !this.target.liveSearch ||
          !length ||
          length < lumine.config.get("search-panel.liveSearchMinimumCharacters") ||
          this.target.isPending() ||
          !this.element.classList.contains("has-results")
        )
          this.updateResultsUi(this.target.getResultCount());
        // Project Find shares the input buffer. Typing in that panel must
        // not run a second, hidden document search.
        if (visible) this.queueLiveSearch();
        else if (!length) this.liveSearch();
      }),
      this.findEditor.onDidStopChanging(() => {
        if (this.waitForIdle) this.liveSearch();
      }),
    );
    this.refs.nextButton.addEventListener("click", (e) =>
      e.shiftKey
        ? this.findPrevious({ focusEditorAfter: true })
        : this.findNext({ focusEditorAfter: true }),
    );
    this.refs.findAllButton.addEventListener("click", this.findAll.bind(this));

    this.refs.replaceNextButton.addEventListener("click", (e) =>
      e.shiftKey
        ? this.replacePrevious({ focusEditorAfter: true })
        : this.replaceNext({ focusEditorAfter: true }),
    );
    this.refs.replaceAllButton.addEventListener("click", this.replaceAll.bind(this));

    this.subscriptions.add(
      lumine.commands.add(this.findEditor.element, {
        "core:confirm": () => this.confirm(),
        "search-panel:confirm": () => this.confirm(),
        "search-panel:show-previous": {
          description: "Put the previous search back in the find field.",
          didDispatch: () => this.showPrevious(),
        },
      }),
    );

    this.subscriptions.add(
      lumine.commands.add(this.replaceEditor.element, {
        // Confirming from the replace field keeps the caret there, so a run of
        // replacements is a run of enters.
        "core:confirm": () => this.replaceNext({ fieldToFocus: this.replaceEditor }),
      }),
    );

    this.subscriptions.add(
      lumine.commands.add(this.element, {
        "core:cancel": (event) => {
          event.stopPropagation();
          this.panel?.hide();
        },
        "search-panel:focus-next": {
          description: "Move focus to the next field of the panel.",
          didDispatch: this.toggleFocus.bind(this),
        },
        "search-panel:focus-previous": {
          description: "Move focus to the previous field of the panel.",
          didDispatch: this.toggleFocus.bind(this),
        },
        "search-panel:toggle-regex-option": {
          description: "Read the find pattern as a regular expression.",
          didDispatch: this.toggleRegexOption.bind(this),
        },
        "search-panel:toggle-case-option": {
          description: "Require the match to have the case the pattern is written in.",
          didDispatch: this.toggleCaseOption.bind(this),
        },
        "search-panel:toggle-selection-option": {
          description: "Search only inside what is selected in the editor.",
          didDispatch: this.toggleSelectionOption.bind(this),
        },
        "search-panel:toggle-whole-word-option": {
          description: "Match whole words only, never a part of a longer one.",
          didDispatch: this.toggleWholeWordOption.bind(this),
        },
      }),
    );

    // Result events are subscribed per-target in subscribeToTarget(). Option
    // changes live on the shared FindOptions, so they are wired once here.
    this.subscriptions.add(
      this.target.getFindOptions().onDidChange(this.updateOptionViews.bind(this)),
    );
    this.subscriptions.add(
      this.target.getFindOptions().onDidChangeUseRegex(this.updateSyntaxHighlighting.bind(this)),
    );

    this.refs.closeButton.addEventListener("mousedown", (e) => e.preventDefault());
    this.refs.closeButton.addEventListener("click", () => this.panel && this.panel.hide());
    this.refs.regexOptionButton.addEventListener("click", this.toggleRegexOption.bind(this));
    this.refs.caseOptionButton.addEventListener("click", this.toggleCaseOption.bind(this));
    this.refs.selectionOptionButton.addEventListener(
      "click",
      this.toggleSelectionOption.bind(this),
    );
    this.refs.wholeWordOptionButton.addEventListener(
      "click",
      this.toggleWholeWordOption.bind(this),
    );

    this.element.addEventListener("focus", () => this.findEditor.element.focus());
    this.element.addEventListener("click", (e) => {
      if (e.target.tagName === "button") this.window.getElement()?.focus();
    });
  }

  focusFindEditor() {
    let selectedText = this.target.getSelectedText({ singleLine: true, automatic: true });
    if (selectedText && this.target.getFindOptions().useRegex)
      selectedText = Util.escapeRegex(selectedText);
    Util.selectField(this.findEditor, selectedText);
  }

  focusReplaceEditor() {
    const selectedText = this.target.getSelectedText({ singleLine: true, automatic: true });
    Util.selectField(this.replaceEditor, selectedText);
  }

  toggleFocus() {
    if (this.findEditor.element.hasFocus()) {
      this.replaceEditor.element.focus();
    } else {
      this.findEditor.element.focus();
    }
  }

  confirm() {
    this.findNext({
      focusEditorAfter: lumine.config.get("search-panel.focusEditorAfterSearch"),
    });
  }

  showPrevious() {
    this.findPrevious({
      focusEditorAfter: lumine.config.get("search-panel.focusEditorAfterSearch"),
    });
  }

  retireDraft() {
    if (this.liveDraft?.preparing) {
      this.target.cancelDraft();
      this.element.ariaBusy = "false";
    }
    this.liveDraft = null;
  }

  cancelLiveSearch() {
    this.retireDraft();
    if (this.liveFrame) {
      this.liveFrame.window.cancelAnimationFrame(this.liveFrame.id);
      this.liveFrame = null;
    }
    this.waitForIdle = false;
  }

  queueLiveSearch(revealing = false) {
    const options = this.target.getFindOptions();
    // External adapters control their own scans. Searching within selections
    // can require one session per scope, so retain the idle path there.
    if (
      !revealing &&
      this.findBuffer.getLength() &&
      (!this.target.liveSearch || (options.useRegex && options.inCurrentSelection))
    ) {
      this.cancelLiveSearch();
      this.waitForIdle = true;
      return;
    }
    this.waitForIdle = false;
    if (this.liveFrame) {
      this.liveFrame.pending = true;
      return;
    }
    const window = this.element.ownerDocument.defaultView;
    const frame = (this.liveFrame = { window, pending: true });
    const run = () => {
      frame.pending = false;
      if (!this.destroyed && this.panel.isVisible())
        this.liveSearch({ typing: !revealing, scheduled: true });
    };
    frame.id = window.requestAnimationFrame(() => {
      if (this.liveFrame !== frame) return;
      this.liveFrame = null;
      if (frame.pending) run();
    });
    // Let the editor include the highlights in the upcoming paint. Collapse
    // synchronous edits and keep just the latest further input for the frame.
    if (!revealing && !this.target.isPending())
      window.queueMicrotask(() => {
        // Deactivation withdraws the package before asynchronous view teardown.
        if (this.liveFrame === frame && lumine.packages.isPackageActive("search-panel")) run();
      });
  }

  liveSearch({ typing = false, scheduled = false } = {}) {
    if (!scheduled) this.cancelLiveSearch();
    const findPattern = this.findEditor.getText();
    const options = this.target.getFindOptions();
    let eligible =
      !findPattern ||
      findPattern.length >= lumine.config.get("search-panel.liveSearchMinimumCharacters");
    let regex;
    if (eligible && findPattern && options.useRegex) {
      if (this.target.compileDraft && !options.inCurrentSelection) {
        try {
          regex = this.target.compileDraft(findPattern);
          eligible = !regex.test("");
        } catch {
          // A half-typed group or character class is normal. Report syntax
          // errors only if the pattern is still invalid at rest or on Enter.
          if (!typing) return this.target.search(findPattern);
          eligible = false;
        }
        if (typing && !eligible) {
          this.waitForIdle = true;
          return;
        }
      } else eligible = !this.target.patternMatchesEmptyString(findPattern);
    }
    if (eligible) {
      if (findPattern) this.liveDraft = { followed: !this.findEditor.element.hasFocus() };
      if (regex) return this.previewRegex(findPattern, regex);
      if (this.target.liveSearch) return this.target.liveSearch(findPattern);
      return this.target.search(findPattern);
    }
    // Retire the previous highlights, but keep an explicit search (Enter)
    // for a short pattern when its delayed input notification arrives.
    const previous = options.findPattern;
    if (previous && previous !== findPattern) return this.target.search("");
  }

  async previewRegex(pattern, regex) {
    const draft = this.liveDraft;
    const options = this.target.getFindOptions();
    const query = options.queryRevision;
    draft.preparing = true;
    this.element.ariaBusy = "true";
    // Keep controls stable along with the highlights. Explicit commands
    // always run search() for the current field before editing the document.
    await this.target.liveSearch(pattern, regex);
    if (this.destroyed || draft !== this.liveDraft) return;
    draft.preparing = false;
    // A document edit can invalidate a worker snapshot while the field
    // still has the same draft. Retry only while that draft owns the view.
    if (
      query === options.queryRevision &&
      options.findPattern !== pattern &&
      this.target.isUsable() &&
      this.panel.isVisible()
    ) {
      this.queueLiveSearch();
    } else if (this.element.ariaBusy === "true") {
      this.updateResultsUi(this.target.getResultCount());
    }
  }

  search(findPattern, options) {
    if (arguments.length === 1 && typeof findPattern === "object") {
      options = findPattern;
      findPattern = null;
    }
    if (findPattern == null) findPattern = this.findEditor.getText();
    else if (this.findEditor.getText() !== findPattern) this.findEditor.setText(findPattern);
    this.cancelLiveSearch();
    return this.target.search(findPattern, options);
  }

  findAll(options = { focusEditorAfter: true }) {
    return this.navigate("all", options);
  }

  findNext(options = { focusEditorAfter: false }) {
    return this.navigate("next", options);
  }

  findPrevious(options = { focusEditorAfter: false }) {
    return this.navigate("previous", options);
  }

  // Run the current query and move the target's selection. `kind` is one of
  // "next" | "previous" | "all"; the target owns the actual
  // scroll/select/reveal and reports whether the move wrapped around.
  navigate(kind, { focusEditorAfter, fieldToFocus, scrollMode = "zone" } = {}) {
    this.search();
    this.findHistoryCycler.store();

    if (this.target.getResultCount() > 0 || this.target.isPending?.()) {
      const revision = this.targetRevision;
      let result;
      switch (kind) {
        case "all":
          result = this.target.selectAll({ mode: scrollMode });
          break;
        case "previous":
          result = this.target.selectPrevious({ mode: scrollMode });
          break;
        default:
          result = this.target.selectNext({ mode: scrollMode });
      }
      const finish = (result) => {
        if (!result?.found || this.destroyed || revision !== this.targetRevision) return;
        if (result && result.wrapped) {
          this.showWrapIcon(result.wrapped === "up" ? "icon-move-up" : "icon-move-down");
        }
        if (fieldToFocus) {
          Util.focusField(fieldToFocus);
        } else if (focusEditorAfter) {
          this.window.getElement()?.focus();
        } else {
          Util.focusField(this.findEditor);
        }
      };
      if (result?.then) return result.then(finish, () => {});
      return finish(result);
    } else {
      lumine.notifications.beep();
    }
  }

  replaceNext(options = { focusEditorAfter: true }) {
    return this.replace("next", options);
  }

  replacePrevious(options = { focusEditorAfter: true }) {
    return this.replace("previous", options);
  }

  replaceCurrent() {
    this.search();
    this.findHistoryCycler.store();
    this.replaceHistoryCycler.store();

    if (
      this.target.canReplace() &&
      (this.target.getResultCount() > 0 || this.target.isPending?.())
    ) {
      return this.target.replaceCurrentMatch(this.replaceEditor.getText(), "next");
    } else {
      lumine.notifications.beep();
    }
  }

  replace(direction, options = { focusEditorAfter: true }) {
    this.search();
    this.findHistoryCycler.store();
    this.replaceHistoryCycler.store();

    if (
      this.target.canReplace() &&
      (this.target.getResultCount() > 0 || this.target.isPending?.())
    ) {
      const revision = this.targetRevision;
      const replacement = this.target.replaceCurrentMatch(this.replaceEditor.getText(), direction);
      // Even a synchronous edit can activate another tab in a change listener.
      const finish = (replaced) => {
        if (replaced !== false && !this.destroyed && revision === this.targetRevision)
          return this.navigate(direction, options);
      };
      if (replacement?.then) return replacement.then(finish, () => {});
      return finish(replacement);
    } else {
      lumine.notifications.beep();
    }
  }

  replaceAll() {
    this.search();
    if (
      this.target.canReplace() &&
      (this.target.getResultCount() > 0 || this.target.isPending?.())
    ) {
      this.findHistoryCycler.store();
      this.replaceHistoryCycler.store();
      return this.target.replaceAll(this.replaceEditor.getText());
    } else {
      lumine.notifications.beep();
    }
  }

  markersUpdated() {
    // Viewport refills don't change totals. Selection has its own event.
    if (
      this.target.isPresentationUpdate?.() ||
      (this.liveDraft?.preparing && !this.currentPattern())
    )
      return;
    const scrollToLiveResult =
      this.liveDraft && !this.liveDraft.followed && !this.target.isPending();
    if (scrollToLiveResult) this.liveDraft.followed = true;
    this.updateResultsUi(this.target.getResultCount(), { scrollToLiveResult });
  }

  currentPattern() {
    const { findPattern } = this.target.getFindOptions();
    if (!findPattern || findPattern.length !== this.findBuffer.getLength()) return "";
    return findPattern === this.findBuffer.getText() ? findPattern : "";
  }

  updateResultsUi(results, { scrollToLiveResult = false } = {}) {
    const pattern = this.currentPattern();
    this.updateFindEnablement();
    this.updateReplaceEnablement(pattern ? results : 0);
    // An earlier scan can still publish while the user is typing.
    if (!pattern) return this.clearMessage();
    const error = this.target.getError();
    if (error) return this.findError(error);

    const pending = this.target.isPending();
    this.setResultCounter(results, pending);
    if (this.element.ariaBusy !== String(pending)) this.element.ariaBusy = String(pending);
    this.element.classList.toggle("has-results", results > 0 && (!pending || !!this.liveDraft));
    this.element.classList.toggle("has-no-results", !pending && results === 0);
    if (pending) return this.setInfoMessage("Find in Current Buffer");

    const resultsStr = results ? `${results} ${pluralize(results, "result")}` : "No results";
    this.setInfoMessage(`${resultsStr} found for '${pattern}'`);
    if (
      scrollToLiveResult &&
      this.findEditor.getElement().hasFocus() &&
      results > 0 &&
      lumine.config.get("search-panel.scrollToResultOnLiveSearch")
    ) {
      // A draft is not an explicit Find Next. Never write intermediate
      // prefixes to history, flash the selection or take focus on completion.
      const draft = this.liveDraft;
      const options = { mode: "nearest" };
      if (this.target.liveSearch)
        options.isCurrent = () => draft === this.liveDraft && this.findEditor.element.hasFocus();
      this.target.selectFirstFromCursor(options);
    }
  }

  findError(error) {
    if (!this.currentPattern()) return;
    this.clearMessage(error);
  }

  updateResultCounter() {
    if (!this.currentPattern() || this.target.getError()) return;
    this.setResultCounter(this.target.getResultCount(), this.target.isPending());
  }

  setResultCounter(total, pending) {
    let text;
    const index = pending ? -1 : this.target.getCurrentResultIndex();
    if (pending) {
      text = total ? `${total}+` : "";
    } else if (index > -1) {
      text = `${index + 1} of ${total}`;
    } else if (total === 0) {
      text = "no results";
    } else if (total === 1) {
      text = "1 found";
    } else {
      text = `${total} found`;
    }

    if (this.refs.resultCounter.textContent !== text) this.refs.resultCounter.textContent = text;
  }

  setInfoMessage(message, isError = false) {
    const label = this.refs.descriptionLabel;
    if (label.textContent !== message) {
      label.textContent = message;
      label.title = message;
    }
    label.classList.toggle("text-error", isError);
  }

  setErrorMessage(errorMessage) {
    this.setInfoMessage(errorMessage, true);
  }

  clearMessage(error) {
    if (this.element.ariaBusy !== "false") this.element.ariaBusy = "false";
    this.element.classList.toggle("has-results", false);
    this.element.classList.toggle("has-no-results", false);
    if (this.refs.resultCounter.textContent) this.refs.resultCounter.textContent = "";
    if (error) this.setErrorMessage(error.message);
    else this.setInfoMessage("Find in Current Buffer");
  }

  setSelectionAsFindPattern({ search = true } = {}) {
    try {
      let findPattern = this.target.getSelectedText() || this.target.getWordUnderCursor();
      if (this.target.getFindOptions().useRegex) findPattern = Util.escapeRegex(findPattern);
      if (!findPattern) return;
      Util.selectField(this.findEditor, findPattern);
      if (search) this.search();
      return true;
    } catch (error) {
      reportQueryError(error, this);
      return false;
    }
  }

  setSelectionAsReplacePattern() {
    try {
      const replacePattern = this.target.getSelectedText() || this.target.getWordUnderCursor();
      if (!replacePattern) return false;
      Util.selectField(this.replaceEditor, replacePattern);
      return true;
    } catch (error) {
      reportQueryError(error, this);
      return false;
    }
  }

  findNextSelected() {
    if (this.setSelectionAsFindPattern({ search: false }) !== false)
      return this.findNext({ focusEditorAfter: true });
  }

  findPreviousSelected() {
    if (this.setSelectionAsFindPattern({ search: false }) !== false)
      return this.findPrevious({ focusEditorAfter: true });
  }

  updateOptionViews(changes) {
    if (changes && !buttonOptions.some((key) => key in changes)) return;
    const { useRegex, caseSensitive, inCurrentSelection, wholeWord } = this.target.getFindOptions();
    Util.setOptionButtonState(this.refs.regexOptionButton, useRegex);
    Util.setOptionButtonState(this.refs.caseOptionButton, caseSensitive);
    Util.setOptionButtonState(this.refs.selectionOptionButton, inCurrentSelection);
    Util.setOptionButtonState(this.refs.wholeWordOptionButton, wholeWord);
    const label = [];
    if (useRegex) label.push("Regex");
    label.push(caseSensitive ? "Case Sensitive" : "Case Insensitive");
    if (inCurrentSelection) label.push("Within Current Selection");
    if (wholeWord) label.push("Whole Word");
    const text = label.join(", ");
    this.refs.optionsLabel.textContent = text;
    this.refs.optionsLabel.title = text;
  }

  prepareRegex() {
    this.regexPreparation?.dispose();
    this.regexPreparation = null;
    if (this.panel?.isVisible() && this.target.getFindOptions().useRegex)
      this.regexPreparation = this.target.prepareRegex?.();
  }

  updateSyntaxHighlighting() {
    this.prepareRegex();
    Util.updateSearchGrammars(
      this.findEditor,
      this.replaceEditor,
      this.target.getFindOptions().useRegex,
    );
  }

  anyMarkersAreSelected() {
    return this.target.hasSelectionMatchingResult();
  }

  toggleRegexOption() {
    this.search({ useRegex: !this.target.getFindOptions().useRegex });
    if (!this.anyMarkersAreSelected()) {
      this.target.selectNext();
    }
  }

  toggleCaseOption() {
    this.search({ caseSensitive: !this.target.getFindOptions().caseSensitive });
    if (!this.anyMarkersAreSelected()) {
      this.target.selectNext();
    }
  }

  toggleSelectionOption() {
    this.search({
      inCurrentSelection: !this.target.getFindOptions().inCurrentSelection,
    });

    if (this.target.isSelectionEmpty()) {
      this.target.selectNext();
    }
  }

  toggleWholeWordOption() {
    this.search(this.findEditor.getText(), {
      wholeWord: !this.target.getFindOptions().wholeWord,
    });
    if (!this.anyMarkersAreSelected()) {
      this.target.selectNext();
    }
  }

  clear() {
    this.findEditor.setText("");
    this.replaceEditor.setText("");
  }

  updateFindEnablement() {
    let usable = this.target.isUsable();
    let isDisabled = this.refs.findAllButton.classList.contains("disabled");
    let hadFindTooltip = !!this.findTooltipSubscriptions;

    if (hadFindTooltip && usable !== isDisabled) return;
    if (hadFindTooltip) this.findTooltipSubscriptions.dispose();
    this.findTooltipSubscriptions = new CompositeDisposable();

    if (usable) {
      this.refs.findAllButton.classList.remove("disabled");
      this.refs.nextButton.classList.remove("disabled");

      this.findTooltipSubscriptions.add(
        lumine.tooltips.add(this.refs.nextButton, {
          title: "Find Next",
          keyBindingCommand: "search-panel:find-next",
          keyBindingTarget: this.findEditor.element,
        }),
      );
      this.findTooltipSubscriptions.add(
        lumine.tooltips.add(this.refs.findAllButton, {
          title: "Find All",
          keyBindingCommand: "search-panel:find-all",
          keyBindingTarget: this.findEditor.element,
        }),
      );
    } else {
      this.refs.findAllButton.classList.add("disabled");
      this.refs.nextButton.classList.add("disabled");

      this.findTooltipSubscriptions.add(
        lumine.tooltips.add(this.refs.nextButton, {
          title: "Find Next [when in a text document]",
        }),
      );
      this.findTooltipSubscriptions.add(
        lumine.tooltips.add(this.refs.findAllButton, {
          title: "Find All [when in a text document]",
        }),
      );
    }
  }

  updateReplaceEnablement(results = this.target.getResultCount()) {
    const canReplace = this.target.canReplace() && results > 0;
    const disabled = this.refs.replaceAllButton.classList.contains("disabled");
    if (this.replaceTooltipSubscriptions && canReplace !== disabled) return;

    if (this.replaceTooltipSubscriptions) this.replaceTooltipSubscriptions.dispose();
    this.replaceTooltipSubscriptions = new CompositeDisposable();

    if (canReplace) {
      this.refs.replaceAllButton.classList.remove("disabled");
      this.refs.replaceNextButton.classList.remove("disabled");

      this.replaceTooltipSubscriptions.add(
        lumine.tooltips.add(this.refs.replaceNextButton, {
          title: "Replace Next",
          keyBindingCommand: "search-panel:replace-next",
          keyBindingTarget: this.replaceEditor.element,
        }),
      );
      this.replaceTooltipSubscriptions.add(
        lumine.tooltips.add(this.refs.replaceAllButton, {
          title: "Replace All",
          keyBindingCommand: "search-panel:replace-all",
          keyBindingTarget: this.replaceEditor.element,
        }),
      );
    } else {
      this.refs.replaceAllButton.classList.add("disabled");
      this.refs.replaceNextButton.classList.add("disabled");

      this.replaceTooltipSubscriptions.add(
        lumine.tooltips.add(this.refs.replaceNextButton, {
          title: "Replace Next [when there are results]",
        }),
      );
      this.replaceTooltipSubscriptions.add(
        lumine.tooltips.add(this.refs.replaceAllButton, {
          title: "Replace All [when there are results]",
        }),
      );
    }
  }

  createWrapIcon() {
    this.wrapIcon = this.element.ownerDocument.createElement("div");
  }

  showWrapIcon(icon) {
    if (!lumine.config.get("search-panel.showSearchWrapIcon")) return;
    let host = this.target.getWrapIconHost();
    if (!host) return;

    host.appendChild(this.wrapIcon);

    this.wrapIcon.className = `find-wrap-icon ${icon} visible`;
    clearTimeout(this.wrapTimeout);
    this.wrapTimeout = setTimeout(() => this.wrapIcon.classList.remove("visible"), 500);
  }
};
