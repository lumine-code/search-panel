const { CompositeDisposable } = require("lumine");
const ResultRowView = require("./result-row-view");
const {
  LeadingContextRow,
  TrailingContextRow,
  ResultPathRow,
  MatchRow,
  ResultRowGroup,
} = require("./result-row");

const ListView = require("./list-view");
const etch = require("@lumine-code/etch");
const { binarySearch } = require("./helpers");
const path = require("path");
const $ = etch.dom;

const reverseDirections = {
  left: "right",
  right: "left",
  up: "down",
  down: "up",
};

const filepathComp = (path1, path2) => path1.localeCompare(path2);

// A row can move when the file is sorted or its context changes. If the
// selected match disappears, keep its file selected instead of a context line.
function selectedOffset(rows, selected) {
  if (!(selected instanceof MatchRow)) return 0;
  const index = binarySearch(
    rows,
    selected.data.lineNumber,
    (row, line) => row.data.lineNumber - line,
    1,
  );
  return rows[index] instanceof MatchRow ? index : 0;
}

function resultIndex(rows, index) {
  const row = rows[index];
  if (row instanceof LeadingContextRow) return index + row.rowOffset;
  if (row instanceof TrailingContextRow) return index - row.rowOffset;
  return index;
}

// Each match owns one contiguous block of context. Usually a single step
// reaches a new result. For long blocks, locate the edge by binary search.
function adjacentResult(rows, index, direction) {
  if (index < 0) return 0;
  if (resultIndex(rows, index + direction) !== index) return index + direction;
  const group = rows[index].group;
  const local = index - group.firstRowIndex;
  let low = 1;
  let high = direction > 0 ? group.rows.length - local : local;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (resultIndex(rows, index + mid * direction) === index) low = mid + 1;
    else high = mid;
  }
  return index + low * direction;
}

module.exports = class ResultsView {
  constructor({ model, paneItem, collapseNewResults = false }) {
    this.model = model;
    this.paneItem = paneItem;
    this.collapseNewResults = collapseNewResults;
    this.pixelOverdraw = 100;
    this.heightForRow = null;
    this.rebuildRows();

    this.fakeGroup = new ResultRowGroup(
      {
        filePath: "fake-file-path",
        matchCount: 1,
        matches: [
          {
            range: [
              [0, 1],
              [0, 2],
            ],
            leadingContextLines: ["test-line-before"],
            trailingContextLines: ["test-line-after"],
            lineTextOffset: 1,
            lineText: "fake-line-text",
            matchText: "fake-match-text",
          },
        ],
      },
      {
        leadingContextLineCount: 1,
        trailingContextLineCount: 0,
      },
    );

    etch.initialize(this);

    this.bindResizeObserver();
    this.mouseHandler = this.handleClick.bind(this);
    this.element.addEventListener("mousedown", this.mouseHandler);

    this.modelSubscriptions = new CompositeDisposable();
    this.subscribeToModel();
    this.subscriptions = new CompositeDisposable(
      lumine.config.observe("editor.fontFamily", this.fontFamilyChanged.bind(this)),

      lumine.commands.add(this.element, {
        "core:move-up": this.moveUp.bind(this),
        "core:move-down": this.moveDown.bind(this),
        "core:move-left": this.collapseResult.bind(this),
        "core:move-right": this.expandResult.bind(this),
        "core:page-up": this.pageUp.bind(this),
        "core:page-down": this.pageDown.bind(this),
        "core:move-to-top": this.moveToTop.bind(this),
        "core:move-to-bottom": this.moveToBottom.bind(this),
        "core:confirm": this.confirmResult.bind(this),
        "core:copy": this.copyResult.bind(this),
        "search-panel:copy-path": {
          description: "Copy the path of the file holding the selected result.",
          isAvailable: () => this.hasSelectedResult(),
          didDispatch: this.copyPath.bind(this),
        },
        "search-panel:open-in-new-tab": {
          description: "Open the selected result in a tab that outlives the search.",
          isAvailable: () => this.hasSelectedResult(),
          didDispatch: this.openInNewTab.bind(this),
        },
      }),
      lumine.views.addWindowParticipant(this.element, this),
    );
    if (typeof lumine.scrollbars.createPageScroller === "function") {
      this.scrollNavigation = lumine.scrollbars.bindNavigation(this.element, {
        stepsOnly: true,
        viewport: this.refs.listView.element,
        wheel: { getLineHeight: () => this.matchRowHeight || 16 },
        onScroll: () => this.refs.listView.updateViewport(),
      });
      this.subscriptions.add(this.scrollNavigation);
    }
  }

  didAttachToWindow() {
    if (this.destroyed) return;
    this.bindResizeObserver();
    this.invalidateItemHeights();
  }

  prepareWindowChange() {
    this.cancelNavigation();
  }

  bindResizeObserver() {
    const window = this.element.ownerDocument.defaultView;
    if (this.resizeWindow === window) return;
    this.resizeObserver?.disconnect();
    this.resizeWindow = window;
    const observer = new window.ResizeObserver(() => {
      if (!this.destroyed && this.resizeObserver === observer) this.invalidateItemHeights();
    });
    this.resizeObserver = observer;
    observer.observe(this.element);
  }

  rebuildRows() {
    this.orderRequest?.abort();
    this.revealSelection = null;
    this.startAtTop = false;
    this.preservePosition = false;
    this.groupsByPath = new Map();
    this.groups = Object.values(this.model.results).map((result) => {
      const group = new ResultRowGroup(
        result,
        this.model.getFindOptions(),
        this.collapseNewResults,
      );
      this.groupsByPath.set(result.filePath, group);
      return group;
    });
    this.rebuildDisplayedRows(null);
  }

  // Keep the latest result for each path immediately. Build its match rows,
  // remove retired files and assign indices together on the next read, even
  // when a command arrives before the scheduled paint.
  get resultRowGroups() {
    if (this.rowsStale) this.flushRows();
    return this.groups;
  }

  get resultRows() {
    if (this.rowsStale) this.flushRows();
    return this.rows;
  }

  get selectedRowIndex() {
    if (this.rowsStale) this.flushRows();
    return this.selectionIndex;
  }

  set selectedRowIndex(index) {
    this.selectionIndex = index;
  }

  // Publish both coordinates with the same projection. A click near the
  // bottom of a large result must not visit every preceding file.
  appendDisplayedGroup(group) {
    if (!group.data.isCollapsed && group.rows === group.collapsedRows)
      group.generateRows(this.model.getFindOptions());
    const rows = group.displayedRows();
    group.index = this.rowGroupLengths.length;
    group.firstRowIndex = this.rows.length;
    this.rowGroupLengths.push(rows.length);
    // A single file with context can exceed V8's argument limit.
    for (const row of rows) this.rows.push(row);
    return rows;
  }

  // A file refresh often changes only the text. If every affected file
  // still displays the same lines in the same roles, the selection, anchor
  // and height prefix sums are already correct. Validate the whole batch
  // before changing the array shared with the last painted list.
  flushRows() {
    const changed = this.changedGroups;
    if (
      !changed ||
      this.groups.length !== this.rowGroupLengths.length ||
      this.groups.length !== this.groupsByPath.size
    )
      return this.rebuildDisplayedRows();
    for (const group of changed) {
      if (!group.data.isCollapsed) group.generateRows(this.model.getFindOptions());
      const rows = group.displayedRows();
      if (rows.length !== this.rowGroupLengths[group.index]) return this.rebuildDisplayedRows();
      for (let i = 1; i < rows.length; i++) {
        const old = this.rows[group.firstRowIndex + i];
        if (
          old.constructor !== rows[i].constructor ||
          (old.lineNumber ?? old.data.lineNumber) !==
            (rows[i].lineNumber ?? rows[i].data.lineNumber)
        )
          return this.rebuildDisplayedRows();
      }
    }
    this.rowsStale = false;
    this.changedGroups = null;
    for (const group of changed) {
      const rows = group.displayedRows();
      const start = group.firstRowIndex;
      this.refs.listView.invalidateItems(start, start + rows.length);
      for (let i = 0; i < rows.length; i++) this.rows[start + i] = rows[i];
    }
  }

  rebuildDisplayedRows(selected = this.rows[this.selectionIndex]) {
    this.rowsStale = false;
    this.changedGroups = null;
    this.rowGroupLengths = [];
    this.rows = [];
    this.selectedRowIndex = -1;
    const groups = this.groups;
    const pruning = groups.length !== this.groupsByPath.size;
    if (pruning) this.groups = [];
    for (const group of groups) {
      if (pruning) {
        // A path may be added again during the same batch. Only its new
        // group belongs in the list, at its new position.
        if (this.groupsByPath.get(group.data.filePath) !== group) {
          if (group === selected?.group && this.rows.length)
            this.selectedRowIndex = resultIndex(this.rows, this.rows.length - 1);
          continue;
        }
        this.groups.push(group);
      }
      const rows = this.appendDisplayedGroup(group);
      if (group === selected?.group) {
        this.selectedRowIndex = group.firstRowIndex + selectedOffset(rows, selected);
      }
    }
    if (this.selectedRowIndex < 0 && this.rows.length) this.selectedRowIndex = 0;
    this.invalidateCommandState();
  }

  hasSelectedResult() {
    // Availability is queried before a paint too. If the selection was
    // removed, a nonempty projection will always choose a replacement.
    return !this.destroyed && this.selectionIndex >= 0 && this.groupsByPath.size > 0;
  }

  invalidateCommandState() {
    const available = this.hasSelectedResult();
    if (this.element && available !== this.commandSelectionAvailable) {
      this.commandSelectionAvailable = available;
      lumine.commands.invalidateAvailability({ target: this.element });
    }
  }

  subscribeToModel() {
    const releasePendingRows = () => {
      if (this.refs.listView.element.inert) etch.update(this);
    };
    if (this.model.sorting) {
      this.modelSubscriptions.add(
        this.model.onDidChangeFileOrder(() => this.scheduleFileOrder()),
        this.model.onDidFinishSearching(() => this.scheduleFileOrder()),
      );
      this.scheduleFileOrder();
    }
    this.modelSubscriptions.add(
      this.model.onDidAddResult(this.didAddResult.bind(this)),
      this.model.onDidSetResult(this.didSetResult.bind(this)),
      this.model.onDidRemoveResult(this.didRemoveResult.bind(this)),
      this.model.onDidClearSearchState(this.didClearSearchState.bind(this)),
      this.model.onDidFinishSearching(releasePendingRows),
      this.model.onDidCancelSearching(releasePendingRows),
      this.model.onDidClearReplacementState(() => {
        if (this.previewReplacement === null) etch.update(this);
      }),
      this.model.getFindOptions().onDidChangeReplacePattern(() => etch.update(this)),
    );
  }

  setModel(model) {
    if (model === this.model) {
      return;
    }

    this.cancelNavigation();
    this.modelSubscriptions.dispose();
    this.scrollRestore = null;
    this.appendUpdate = null;
    this.model = model;
    this.rebuildRows();
    this.modelSubscriptions = new CompositeDisposable();
    this.subscribeToModel();
  }

  update({ model, collapseNewResults = false }) {
    this.collapseNewResults = collapseNewResults;
    // The pane updates its header independently. Its child already subscribes
    // to the current model, so do not paint the same stream a second time.
    if (model === this.model) return;
    this.setModel(model);
    return etch.update(this);
  }

  destroy() {
    if (this.destroyed) return this.destruction;
    this.destroyed = true;
    this.orderRequest?.abort();
    this.cancelNavigation();
    this.scrollRestoreUpdate?.dispose();
    this.resizeObserver.disconnect();
    this.element.removeEventListener("mousedown", this.mouseHandler);
    this.modelSubscriptions.dispose();
    this.subscriptions.dispose();
    return (this.destruction = etch.destroy(this));
  }

  setCollapseNewResults(value) {
    this.collapseNewResults = value;
  }

  captureViewState() {
    const row = this.selectedRow();
    const pending = this.scrollRestore;
    const scrollTop = this.getScrollTop();
    return {
      paths: this.resultRowGroups.map((group) => group.data.filePath),
      collapsedPaths: this.resultRowGroups
        .filter((group) => group.data.isCollapsed)
        .map((group) => group.data.filePath),
      selected: row && {
        filePath: row.group.data.filePath,
        lineNumber: row.data.lineNumber,
        type: row.constructor.name,
      },
      scrollTop: pending && scrollTop === pending.scrollTop ? pending.desiredScrollTop : scrollTop,
      scrollLeft:
        pending && this.refs.listView.element.scrollLeft === pending.scrollLeft
          ? pending.desiredScrollLeft
          : this.refs.listView.element.scrollLeft,
    };
  }

  restoreViewState(state) {
    const scrollTop = this.refs.listView.element.scrollTop;
    const scrollLeft = this.refs.listView.element.scrollLeft;
    const scrollRestore = (this.scrollRestore = {
      scrollTop,
      scrollLeft,
      desiredScrollTop: state.scrollTop,
      desiredScrollLeft: state.scrollLeft,
    });
    const order = new Map(state.paths.map((filePath, index) => [filePath, index]));
    const collapsed = new Set(state.collapsedPaths);
    this.resultRowGroups.sort(
      (a, b) => (order.get(a.data.filePath) ?? Infinity) - (order.get(b.data.filePath) ?? Infinity),
    );
    for (const group of this.resultRowGroups) {
      group.data.isCollapsed = collapsed.has(group.data.filePath);
      if (!group.data.isCollapsed) group.generateRows(this.model.getFindOptions());
    }
    this.rebuildDisplayedRows(null);
    const selected = state.selected;
    this.selectedRowIndex = selected
      ? this.resultRows.findIndex(
          (row) =>
            row.group.data.filePath === selected.filePath &&
            row.data.lineNumber === selected.lineNumber &&
            row.constructor.name === selected.type,
        )
      : -1;
    if (this.selectedRowIndex < 0 && this.resultRows.length) this.selectedRowIndex = 0;
    etch.update(this).then(() => {
      if (this.destroyed) return;
      this.scrollRestoreUpdate?.dispose();
      this.scrollRestoreUpdate = lumine.views.updateDocument(() => {
        this.scrollRestoreUpdate = null;
        if (this.scrollRestore !== scrollRestore) return;
        this.scrollRestore = null;
        if (this.destroyed) return;
        if (
          this.refs.listView.element.scrollTop !== scrollTop ||
          this.refs.listView.element.scrollLeft !== scrollLeft
        )
          return;
        this.refs.listView.element.scrollTop = state.scrollTop;
        this.refs.listView.element.scrollLeft = state.scrollLeft;
      });
    });
  }

  getRowHeight(resultRow) {
    if (resultRow instanceof LeadingContextRow) {
      return this.contextRowHeight;
    } else if (resultRow instanceof TrailingContextRow) {
      return this.contextRowHeight;
    } else if (resultRow instanceof ResultPathRow) {
      return this.pathRowHeight;
    } else if (resultRow instanceof MatchRow) {
      return this.matchRowHeight;
    }
  }

  // Read against the last committed offsets, even when the final batch of
  // appended paths has not painted yet. Project directly to the new offsets
  // so a sort never mounts the wrong file and then scrolls it out again.
  takeScrollAnchor() {
    if (this.revealSelection) {
      const reveal = this.revealSelection;
      this.revealSelection = null;
      this.preservePosition = false;
      return { index: this.selectedRowIndex, reveal };
    }
    if (this.startAtTop) {
      this.startAtTop = false;
      this.preservePosition = false;
      return { index: 0, inset: 0 };
    }
    if (!this.preservePosition) return;
    this.preservePosition = false;
    const list = this.refs.listView;
    if (list.element.inert || !this.resultRows.length) return;
    const top = list.getScrollTop();
    if (!top) return;
    const first = list.firstVisibleItemIndex(top);
    const previous = list.items[first];
    if (!previous) return;
    const group = this.groupsByPath.get(previous.group.data.filePath);
    if (!group) return;
    const rows = group.displayedRows();
    const offset =
      previous instanceof ResultPathRow
        ? 0
        : binarySearch(
            rows,
            previous.data.lineNumber,
            (row, line) => row.data.lineNumber - line,
            1,
          );
    if (offset < 0) return;
    return { index: group.firstRowIndex + offset, inset: top - list.itemOffsets[first] };
  }

  render() {
    const draft = this.model.getFindOptions().replacePattern;
    const replacePattern =
      this.model.replacedPathCount == null || this.model.replacePattern !== draft
        ? this.model.resolveReplacementText(draft)
        : null;
    if (!this.presentRow || this.previewReplacement !== replacePattern) {
      this.previewReplacement = replacePattern;
      this.presentRow = (row, _index, isSelected) => ({ row, isSelected, replacePattern });
    }

    return $.div(
      {
        className: "results-view focusable-panel",
        tabIndex: "-1",
        style: this.previewStyle,
      },

      // These probes measure styles and fonts. Their content stays constant.
      (this.measurementRows ??= $.ol(
        {
          className: "list-tree has-collapsable-children",
          style: {
            visibility: "hidden",
            position: "absolute",
            overflow: "hidden",
            left: 0,
            top: 0,
            right: 0,
          },
        },
        $(ResultRowView, {
          ref: "dummyResultPathRowView",
          item: { row: this.fakeGroup.rows[0] },
        }),
        $(ResultRowView, {
          ref: "dummyContextRowView",
          item: { row: this.fakeGroup.rows[1] },
        }),
        $(ResultRowView, {
          ref: "dummyMatchRowView",
          item: { row: this.fakeGroup.rows[2] },
        }),
      )),
      $(ListView, {
        ref: "listView",
        hold: Boolean(this.model.inProgressSearchPromise && !this.resultRows.length),
        className: "list-tree has-collapsable-children",
        itemComponent: ResultRowView,
        heightForItem: this.heightForRow,
        items: this.resultRows,
        anchor: this.takeScrollAnchor(),
        selectedIndex: this.selectedRowIndex,
        presentItem: this.presentRow,
      }),
    );
  }

  async invalidateItemHeights() {
    if (this.destroyed) return;
    const { dummyResultPathRowView, dummyMatchRowView, dummyContextRowView } = this.refs;

    const pathRowHeight = dummyResultPathRowView.element.offsetHeight;
    // A hidden pane has no row metrics. Publishing zeroes here replaces
    // the whole virtual list and loses the reading position on return.
    if (!pathRowHeight) return;
    const matchRowHeight = dummyMatchRowView.element.offsetHeight;
    const contextRowHeight = dummyContextRowView.element.offsetHeight;
    if (!matchRowHeight || !contextRowHeight) return;

    if (
      matchRowHeight !== this.matchRowHeight ||
      pathRowHeight !== this.pathRowHeight ||
      contextRowHeight !== this.contextRowHeight
    ) {
      this.matchRowHeight = matchRowHeight;
      this.pathRowHeight = pathRowHeight;
      this.contextRowHeight = contextRowHeight;
      this.heightForRow = (row) => this.getRowHeight(row);
      await etch.update(this);
    }
  }

  invalidateRowGroup(firstRowIndex, groupIndex) {
    const rowGroup = this.resultRowGroups[groupIndex];
    if (!rowGroup.data.isCollapsed) {
      rowGroup.generateRows(this.model.getFindOptions());
    }
    const rows = rowGroup.displayedRows();
    const end = firstRowIndex + this.rowGroupLengths[groupIndex];
    const delta = rows.length - this.rowGroupLengths[groupIndex];
    this.rows = this.resultRows.slice(0, firstRowIndex).concat(rows, this.resultRows.slice(end));
    this.rowGroupLengths[groupIndex] = rows.length;
    for (let i = groupIndex + 1; i < this.resultRowGroups.length; i++) {
      this.resultRowGroups[i].firstRowIndex += delta;
    }
    this.selectRow(rowGroup.data.isCollapsed ? firstRowIndex : firstRowIndex + 1);
  }

  getRowCountBefore(groupIndex) {
    return this.resultRowGroups[groupIndex].firstRowIndex;
  }

  isAtBottom() {
    if (!this.refs.listView) return true;
    const el = this.refs.listView.element;
    return el.clientHeight > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
  }

  didAddResult({ result }) {
    const rowGroup = new ResultRowGroup(
      result,
      this.model.getFindOptions(),
      this.collapseNewResults,
    );

    this.groupsByPath.set(result.filePath, rowGroup);
    this.groups.push(rowGroup);
    this.scheduleFileOrder();
    if (!this.rowsStale) this.appendDisplayedGroup(rowGroup);

    if (this.selectionIndex === -1) {
      this.selectedRowIndex = 0;
      this.startAtTop = true;
      this.invalidateCommandState();
    }

    // Streaming many files into the same paint needs one read of the
    // previous viewport and at most one reveal after the rows arrive.
    const update = etch.update(this);
    if (this.startAtTop) return update;
    if (update === this.appendUpdate) return this.appendFinished;
    this.appendUpdate = update;
    const previousTop = this.getScrollTop();
    this.appendFinished =
      previousTop > 0 && this.isAtBottom()
        ? update.then(() => {
            if (
              !this.destroyed &&
              update === this.appendUpdate &&
              previousTop === this.getScrollTop()
            )
              this.scrollToBottom();
          })
        : update;
    return this.appendFinished;
  }

  didSetResult({ result, filePath }) {
    const rowGroup = this.groupsByPath.get(filePath);
    rowGroup.setResult(result);
    if (!this.rowsStale) this.changedGroups = new Set();
    this.changedGroups?.add(rowGroup);
    this.rowsStale = true;
    this.preservePosition = true;
    etch.update(this);
  }

  didRemoveResult({ filePath }) {
    if (!this.groupsByPath.delete(filePath)) return;
    this.changedGroups = null;
    this.preservePosition = true;
    this.rowsStale = true;
    if (!this.groupsByPath.size) {
      // Retire selection and commands immediately when the last file leaves.
      this.groups = [];
      this.rebuildDisplayedRows(null);
    }
    this.scheduleFileOrder();
    etch.update(this);
  }

  didClearSearchState() {
    this.cancelNavigation();
    this.scrollRestore = null;
    this.appendUpdate = null;
    this.scrollNavigation?.interrupt();
    this.refs.listView.element.inert = true;
    this.rebuildRows();
    etch.update(this);
  }

  handleClick(event) {
    const list = this.refs.listView;
    if (list.element.inert || list.deferred) return;
    const clickedItem = event.target.closest(".list-item");

    if (!clickedItem) return;

    const group = this.groupsByPath.get(clickedItem.dataset.filePath);
    if (!group) return;
    if (this.rowsStale) this.flushRows();
    const groupIndex = group.index;

    if (clickedItem.matches(".context-row, .match-row")) {
      // The third argument restricts the range to omit the path row
      const rowIndex = binarySearch(
        group.rows,
        clickedItem.dataset.matchLineNumber,
        (row, lineNb) => row.data.lineNumber - lineNb,
        1,
      );
      // The DOM can still show the preceding result while Etch catches
      // up. A missing match must never select or open a neighbouring file.
      if (group.data.isCollapsed || !(group.rows[rowIndex] instanceof MatchRow)) return;
      this.selectRow(this.getRowCountBefore(groupIndex) + rowIndex);
    } else {
      // If the user clicks on the left of a match, the match group is collapsed
      this.selectRow(this.getRowCountBefore(groupIndex));
    }

    // Only apply confirmResult (open editor, collapse group) on left click
    if (
      !(event.ctrlKey && process.platform === "darwin") &&
      event.button === 0 &&
      event.which !== 3
    ) {
      this.confirmResult({ pending: event.detail === 1 });
      event.preventDefault();
    }
  }

  // Appends extend the current array. Other edits replace it. While Etch is
  // catching up, the previous list's offsets may refer to a different file.
  currentList() {
    const list = this.refs.listView;
    return list?.items === this.resultRows && list.itemOffsets.length === this.resultRows.length + 1
      ? list
      : null;
  }

  selectRow(i) {
    this.scrollNavigation?.interrupt();
    this.scrollRestore = null;
    this.startAtTop = false;
    this.revealSelection = null;
    this.preservePosition = false;
    if (this.resultRows.length === 0) {
      this.selectedRowIndex = -1;
      this.invalidateCommandState();
      return etch.update(this);
    }

    const index = Math.max(0, Math.min(i, this.resultRows.length - 1));
    this.selectedRowIndex = resultIndex(this.resultRows, index);

    this.invalidateCommandState();
    const list = this.currentList();
    if (!list) {
      // Scrolling against the previous DOM would clamp to the old end.
      // Choose the destination once its own offsets are available.
      this.revealSelection = i >= this.resultRows.length ? "end" : "nearest";
      return etch.update(this);
    }
    if (i >= this.resultRows.length) {
      this.scrollToBottom();
    } else {
      this.scrollToSelectedMatch();
    }

    return list.update({ selectedIndex: this.selectedRowIndex });
  }

  selectFirstResult() {
    return this.selectRow(0);
  }

  revealScrollbar() {
    if (this.resultRows.length && this.refs.listView) {
      lumine.scrollbars.reveal(this.refs.listView.element);
    }
  }

  moveToTop() {
    this.revealScrollbar();
    return this.selectRow(0);
  }

  moveToBottom() {
    this.revealScrollbar();
    return this.selectRow(this.resultRows.length);
  }

  pageUp() {
    return this.movePage(-1);
  }

  pageDown() {
    return this.movePage(1);
  }

  movePage(direction) {
    this.revealScrollbar();
    if (!this.refs.listView) return;
    const distance = this.refs.listView.safeViewportHeight() * direction;
    const list = this.currentList();
    const rows = this.resultRows;
    let index = Math.max(0, this.selectedRowIndex);
    if (!distance || !this.matchRowHeight) return this.selectRow(index);
    if (list) {
      index = list.firstVisibleItemIndex(list.itemOffsets[index] + distance);
    } else {
      // An unpainted append or refresh may invalidate the prefix sums. Walk
      // just one page from the selected row while those offsets catch up.
      let remaining = distance;
      if (remaining < 0) {
        while (index > 0 && remaining < 0) remaining += this.getRowHeight(rows[--index]);
      } else {
        while (index < rows.length) {
          remaining -= this.getRowHeight(rows[index]);
          if (remaining < 0) break;
          index++;
        }
      }
    }
    // Paging within the current match's own context would keep selecting
    // that match forever, even when other results are available.
    if (resultIndex(rows, index) === this.selectedRowIndex)
      index = adjacentResult(rows, this.selectedRowIndex, direction);
    return this.selectRow(index);
  }

  positionOfSelectedResult() {
    const list = this.currentList();
    if (list && this.selectedRowIndex >= 0) return list.itemOffsets[this.selectedRowIndex];
    let y = 0;

    for (let i = 0; i < this.selectedRowIndex; i++) {
      y += this.getRowHeight(this.resultRows[i]);
    }
    return y;
  }

  moveDown() {
    this.revealScrollbar();
    return this.selectRow(adjacentResult(this.resultRows, this.selectedRowIndex, 1));
  }

  moveUp() {
    this.revealScrollbar();
    return this.selectRow(adjacentResult(this.resultRows, this.selectedRowIndex, -1));
  }

  selectedRow() {
    return this.resultRows[this.selectedRowIndex];
  }

  expandResult() {
    if (this.selectedRowIndex === -1) {
      return;
    }
    this.revealScrollbar();

    const rowGroup = this.selectedRow().group;
    const groupIndex = rowGroup.index;
    const rowIndex = this.getRowCountBefore(groupIndex);

    if (!rowGroup.data.isCollapsed) {
      if (this.selectedRowIndex === rowIndex) {
        this.selectRow(rowIndex + 1);
      }
      return;
    }

    rowGroup.data.isCollapsed = false;
    this.invalidateRowGroup(rowIndex, groupIndex);
    return etch.update(this);
  }

  collapseResult() {
    if (this.selectedRowIndex === -1) {
      return;
    }
    this.revealScrollbar();

    const rowGroup = this.selectedRow().group;

    if (rowGroup.data.isCollapsed) {
      return;
    }

    const groupIndex = rowGroup.index;
    const rowIndex = this.getRowCountBefore(groupIndex);

    rowGroup.data.isCollapsed = true;
    this.invalidateRowGroup(rowIndex, groupIndex);
    return etch.update(this);
  }

  // This is the method called when clicking a result or pressing enter
  async confirmResult({ pending } = {}) {
    if (this.destroyed || this.selectedRowIndex === -1) {
      return;
    }

    const selectedRow = this.selectedRow();

    if (selectedRow instanceof MatchRow) {
      this.revealScrollbar();
      return this.openResult(selectedRow, { pending });
    } else if (selectedRow.group.data.isCollapsed) {
      this.expandResult();
    } else {
      this.collapseResult();
    }
  }

  copyResult() {
    if (this.selectedRowIndex === -1) {
      return;
    }

    const selectedRow = this.selectedRow();
    if (selectedRow.data.matches) {
      // TODO - If row has multiple matches, copy them all, using the same
      // algorithm as `Selection.copy`; ideally, that algorithm should be
      // isolated for D.R.Y. purposes
      lumine.clipboard.write(selectedRow.data.matches[0].lineText);
    }
  }

  copyPath() {
    if (!this.hasSelectedResult()) {
      return;
    }

    const { filePath } = this.selectedRow().group.result;
    let [projectPath, relativePath] = lumine.project.relativizePath(filePath);
    if (projectPath && lumine.project.getDirectories().length > 1) {
      relativePath = path.join(path.basename(projectPath), relativePath);
    }
    lumine.clipboard.write(relativePath);
  }

  async openInNewTab() {
    if (!this.hasSelectedResult()) return;
    this.revealScrollbar();
    return this.openResult(this.selectedRow(), { newTab: true });
  }

  beginNavigation() {
    this.cancelNavigation();
    const pane = this.paneItem && lumine.workspace.paneForItem(this.paneItem);
    const window = pane?.getContainer()?.getWindow();
    if (
      this.destroyed ||
      (this.paneItem && (!window || pane.isDestroyed() || window.isDestroyed()))
    )
      return null;

    const request = {
      pane,
      window,
      controller: new AbortController(),
      subscriptions: new CompositeDisposable(),
    };
    this.navigation = request;
    if (pane) {
      const cancel = () => {
        if (this.navigation === request) this.cancelNavigation();
      };
      request.subscriptions.add(
        pane.onDidRemoveItem(({ item }) => {
          if (item === this.paneItem) cancel();
        }),
        pane.onDidChangeWindow(cancel),
        pane.onWillDestroy(cancel),
        window.onWillDestroy(cancel),
      );
    }
    return request;
  }

  finishNavigation(request) {
    if (this.navigation === request) this.navigation = null;
    request.subscriptions.dispose();
  }

  cancelNavigation() {
    const request = this.navigation;
    if (!request) return;
    this.finishNavigation(request);
    request.controller.abort();
  }

  resultOpenOptions(filePath, { pane, window }, { newTab, pending }) {
    if (newTab) {
      const workspace = lumine.workspace;
      const hasLocalEditor = workspace
        .getPanes()
        .some(
          (candidate) =>
            (!window || candidate.getContainer()?.getWindow() === window) &&
            candidate
              .getItems()
              .some((item) => workspace.isTextEditor(item) && item.getPath() === filePath),
        );
      return {
        pane,
        searchAllPanes: pane ? "window" : hasLocalEditor,
        activatePane: hasLocalEditor,
        activateItem: hasLocalEditor,
      };
    }

    const direction =
      reverseDirections[lumine.config.get("search-panel.projectSearchResultsPaneSplitDirection")];
    if (!pane) return { pane, pending, searchAllPanes: true, split: direction };
    return { pane, pending, searchAllPanes: "window", split: direction, reuseSplitSibling: true };
  }

  async openResult(row, options) {
    const request = this.beginNavigation();
    if (!request) return;
    const { pane, window, controller } = request;
    const workspace = lumine.workspace;
    const { filePath } = row.group.result;
    const match = row.data.matches?.[0];
    try {
      // Programmatic confirmations can come from an inactive results pane.
      // In that case the active pane in the results window owns the presentation.
      const activePane = pane?.getContainer()?.getActivePane();
      const activation = activePane && workspace.capturePaneActivation(activePane);
      if (activation) request.subscriptions.add(activation);
      const openOptions = {
        ...this.resultOpenOptions(filePath, request, options),
        activation,
        signal: controller.signal,
      };
      // Match coordinates address source text, even when the file also
      // has a notebook or grid viewer. File headers keep the default opener.
      if (match) openOptions.opener = "text-editor";
      const editor = await workspace.open(filePath, openOptions);
      if (!match || !workspace.isTextEditor(editor)) return;
      const current = () =>
        this.navigation === request &&
        !editor.isDestroyed() &&
        (!pane ||
          (!pane.isDestroyed() &&
            !window.isDestroyed() &&
            pane.getContainer()?.getWindow() === window &&
            workspace.paneForItem(this.paneItem) === pane &&
            workspace.paneForItem(editor)?.getContainer()?.getWindow() === window));
      if (!current()) return;
      editor.unfoldBufferRow(match.range.start.row);
      if (!current()) return;
      editor.setSelectedBufferRange(match.range, { flash: true, autoscroll: false });
      if (current()) editor.scrollToZone();
    } finally {
      this.finishNavigation(request);
    }
  }

  expandAllResults() {
    return this.setAllCollapsed(false);
  }

  collapseAllResults() {
    return this.setAllCollapsed(true);
  }

  setAllCollapsed(collapsed) {
    let changed = false;
    // Apply the collapse before projecting pending file revisions. Their
    // expanded rows may be very large and would never reach the screen.
    for (const group of this.groups) {
      if (group.data.isCollapsed === collapsed) continue;
      if (this.groupsByPath.get(group.data.filePath) !== group) continue;
      changed = true;
      group.data.isCollapsed = collapsed;
      if (!collapsed) group.generateRows(this.model.getFindOptions());
    }
    if (changed) return this.refreshDisplayedRows();
    return this.currentList() ? Promise.resolve() : etch.update(this);
  }

  scheduleFileOrder() {
    this.orderRequest?.abort();
    // A scan can stream thousands of files. Order one complete snapshot,
    // coalescing any later additions from edited buffers in the same turn.
    if (this.orderQueued || this.model.inProgressSearchPromise || !this.model.sorting?.current)
      return;
    this.orderQueued = true;
    queueMicrotask(() => {
      this.orderQueued = false;
      if (!this.destroyed && !this.model.inProgressSearchPromise && this.model.sorting?.current)
        void this.sortByFile(false);
    });
  }

  async sortByFile(explicit = true) {
    this.orderRequest?.abort();
    const groups = this.resultRowGroups;
    if (groups.length < 2) return;
    const service = this.model.sorting?.current;
    let ordered;
    if (service) {
      const request = (this.orderRequest = new AbortController());
      try {
        ordered = await service.sortProjectPaths(groups.slice(), {
          getPath: (group) => group.result.filePath,
          signal: request.signal,
        });
        if (request.signal.aborted || service !== this.model.sorting.current) return;
      } catch (error) {
        if (request.signal.aborted) return;
        console.error("Unable to sort search results", error);
      } finally {
        if (this.orderRequest === request) this.orderRequest = null;
      }
    }
    if (!ordered) {
      if (!explicit) return;
      ordered = groups.toSorted((a, b) => filepathComp(a.result.filePath, b.result.filePath));
    }
    if (ordered.every((group, i) => group === groups[i])) return;
    this.groups = ordered;
    this.changedGroups = null;
    if (explicit) return this.refreshDisplayedRows();

    this.rowsStale = true;
    this.preservePosition = true;
    return etch.update(this);
  }

  decrementLeadingContextLines() {
    if (this.model.getFindOptions().leadingContextLineCount > 0) {
      this.model.getFindOptions().leadingContextLineCount--;
      return this.contextLinesChanged();
    }
  }

  toggleLeadingContextLines() {
    if (this.model.getFindOptions().leadingContextLineCount > 0) {
      this.model.getFindOptions().leadingContextLineCount = 0;
      return this.contextLinesChanged();
    } else {
      const searchContextLineCountBefore = lumine.config.get(
        "search-panel.searchContextLineCountBefore",
      );
      if (this.model.getFindOptions().leadingContextLineCount < searchContextLineCountBefore) {
        this.model.getFindOptions().leadingContextLineCount = searchContextLineCountBefore;
        return this.contextLinesChanged();
      }
    }
  }

  incrementLeadingContextLines() {
    const searchContextLineCountBefore = lumine.config.get(
      "search-panel.searchContextLineCountBefore",
    );
    if (this.model.getFindOptions().leadingContextLineCount < searchContextLineCountBefore) {
      this.model.getFindOptions().leadingContextLineCount++;
      return this.contextLinesChanged();
    }
  }

  decrementTrailingContextLines() {
    if (this.model.getFindOptions().trailingContextLineCount > 0) {
      this.model.getFindOptions().trailingContextLineCount--;
      return this.contextLinesChanged();
    }
  }

  toggleTrailingContextLines() {
    if (this.model.getFindOptions().trailingContextLineCount > 0) {
      this.model.getFindOptions().trailingContextLineCount = 0;
      return this.contextLinesChanged();
    } else {
      const searchContextLineCountAfter = lumine.config.get(
        "search-panel.searchContextLineCountAfter",
      );
      if (this.model.getFindOptions().trailingContextLineCount < searchContextLineCountAfter) {
        this.model.getFindOptions().trailingContextLineCount = searchContextLineCountAfter;
        return this.contextLinesChanged();
      }
    }
  }

  incrementTrailingContextLines() {
    const searchContextLineCountAfter = lumine.config.get(
      "search-panel.searchContextLineCountAfter",
    );
    if (this.model.getFindOptions().trailingContextLineCount < searchContextLineCountAfter) {
      this.model.getFindOptions().trailingContextLineCount++;
      return this.contextLinesChanged();
    }
  }

  contextLinesChanged() {
    for (const group of this.resultRowGroups) {
      if (!group.data.isCollapsed) group.generateRows(this.model.getFindOptions());
    }
    return this.refreshDisplayedRows();
  }

  refreshDisplayedRows() {
    this.preservePosition = false;
    this.rebuildDisplayedRows();
    this.revealSelection = "nearest";
    return etch.update(this);
  }

  scrollToSelectedMatch() {
    if (this.selectedRowIndex === -1) {
      return;
    }
    if (this.refs.listView) {
      const top = this.positionOfSelectedResult();
      const bottom = top + this.getRowHeight(this.selectedRow());

      const viewportHeight = this.refs.listView.safeViewportHeight();
      const scrollTop = this.getScrollTop();
      if (bottom > scrollTop + viewportHeight) {
        this.setScrollTop(bottom - viewportHeight);
      } else if (top < scrollTop) {
        this.setScrollTop(top);
      }
    }
  }

  scrollToBottom() {
    this.setScrollTop(this.getScrollHeight());
  }

  scrollToTop() {
    this.setScrollTop(0);
  }

  setScrollTop(scrollTop) {
    this.refs.listView?.setScrollTop(scrollTop);
  }

  getScrollTop() {
    return this.refs.listView?.getScrollTop() ?? 0;
  }

  getScrollHeight() {
    const list = this.refs.listView;
    return list ? list.element.scrollHeight || list.itemOffsets.at(-1) : 0;
  }

  fontFamilyChanged(fontFamily) {
    this.previewStyle = { fontFamily };
    etch.update(this);
  }
};
