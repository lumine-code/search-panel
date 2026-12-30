const { Range } = require("lumine");
const { LeadingContextRow, TrailingContextRow, ResultPathRow, MatchRow } = require("./result-row");
const { isEqual, pluralize } = require("./helpers");
const path = require("path");
const assert = require("assert");
const etch = require("@lumine-code/etch");
const $ = etch.dom;

// A minified source line can contain the entire search. Limit only the
// preview, leaving the full model available to Copy and Replace All.
const MAX_HIGHLIGHTS = 64;
const MAX_PREVIEW_UNITS = 2048;
// Blink rounds each inline advance up to the next layout unit.
const UNITS_PER_PIXEL = 64;
const DENSE_PREVIEW_MATCHES = 20;

function excerpt(text, limit, tail = false) {
  if (text.length <= limit) return text;
  if (tail) {
    let start = text.length - limit;
    if (/[\uDC00-\uDFFF]/.test(text[start])) start++;
    return "…" + text.slice(start);
  }
  if (/[\uD800-\uDBFF]/.test(text[limit - 1])) limit--;
  return text.slice(0, limit) + "…";
}

class ResultPathRowView {
  constructor({ groupData, isSelected }) {
    const props = { groupData, isSelected };
    this.props = Object.assign({}, props);

    etch.initialize(this);
    this.updateIcon();
  }

  destroy() {
    this.iconDisposable?.dispose();
    return etch.destroy(this);
  }

  // The registry owns the live decoration. Keep the same virtual node so
  // Etch won't reset the provider's classes on selection or count changes.
  updateIcon() {
    if (this.appliedIcon === this.refs.icon) return;
    this.iconDisposable?.dispose();
    this.appliedIcon = this.refs.icon;
    this.iconDisposable = lumine.icons.applyTo(
      this.refs.icon,
      {
        path: this.props.groupData.filePath,
        context: "search-panel",
        hints: { directory: false },
      },
      { setData: false },
    );
  }

  update({ groupData, isSelected }) {
    const props = { groupData, isSelected };

    if (!isEqual(props, this.props)) {
      this.props = Object.assign({}, props);
      etch.update(this);
    }
  }

  writeAfterUpdate() {
    this.updateIcon();
  }

  preparePath(filePath) {
    this.filePath = filePath;
    let relativePath = filePath;
    if (lumine.project) {
      let rootPath;
      [rootPath, relativePath] = lumine.project.relativizePath(filePath);
      if (rootPath && lumine.project.getDirectories().length > 1) {
        relativePath = path.join(path.basename(rootPath), relativePath);
      }
    }
    this.icon = $.span({
      dataset: { name: path.basename(filePath), path: filePath },
      ref: "icon",
      className: "icon",
    });
    this.name = $.span({ className: "path-name bright" }, relativePath);
  }

  render() {
    const groupData = this.props.groupData;
    if (groupData.filePath !== this.filePath) this.preparePath(groupData.filePath);
    return $.li(
      {
        className: [
          // This triggers the CSS displaying the "expand / collapse" arrows
          // See `static/lumine-ui/styles/lists.css` in the core UI styles for details
          "list-nested-item",
          groupData.isCollapsed ? "collapsed" : "",
          this.props.isSelected ? "selected" : "",
        ]
          .join(" ")
          .trim(),
        key: groupData.filePath,
      },
      $.div(
        {
          className: "list-item path-row",
          dataset: { filePath: groupData.filePath },
        },
        this.icon,
        this.name,
        $.span(
          { ref: "description", className: "path-match-number" },
          `(${groupData.matchCount} match${groupData.matchCount === 1 ? "" : "es"})`,
        ),
      ),
    );
  }
}

class MatchRowView {
  constructor(props) {
    this.props = props;
    this.previewNode = this.generatePreviewNode(props);
    etch.initialize(this);
  }

  update(props) {
    const previous = this.props;
    const changed =
      props.rowData.matches !== previous.rowData.matches ||
      props.replacePattern !== previous.replacePattern ||
      props.uniformReplacement !== previous.uniformReplacement ||
      props.expandReplacement !== previous.expandReplacement ||
      props.previewMetrics !== previous.previewMetrics;
    if (changed) this.previewNode = this.generatePreviewNode(props);
    else if (isEqual(props, previous)) return;
    this.props = props;
    etch.updateSync(this);
  }

  generatePreviewNode({
    rowData: { matches },
    replacePattern,
    uniformReplacement,
    expandReplacement,
    previewMetrics,
  }) {
    const subnodes = [];
    // A long row can have over a hundred inline runs. During a jump keep
    // visible hits styled and combine text beyond the right edge.
    // The full line stays available for selection, copy and replacement.
    const line = matches[0].lineText;
    const compact =
      previewMetrics != null &&
      matches.length >= DENSE_PREVIEW_MATCHES &&
      line.length <= MAX_PREVIEW_UNITS &&
      !/[^\x20-\x7e]/.test(line) &&
      (!replacePattern || !/[^\x20-\x7e]/.test(replacePattern));
    let tail = null;
    let tailWidth = 0;
    const appendToTail = (text) => {
      tailWidth += Math.ceil(text.length * previewMetrics.advance);
      tail += text;
    };

    // The match often repeats verbatim across many rows. Reuse that span
    // only in the same position, where Etch can leave its whole subtree alone.
    const previous = this.previewNode?.children;
    const highlight = (text, className) => {
      if (tail !== null) {
        appendToTail(text);
        return;
      }
      const node = previous?.[subnodes.length];
      subnodes.push(
        node?.props?.className === className && node.children[0]?.text === text
          ? node
          : $.span({ className }, text),
      );
    };

    let prevMatchEnd = matches[0].lineTextOffset;
    let remaining = MAX_PREVIEW_UNITS;
    let shown = 0;
    while (shown < matches.length && shown < MAX_HIGHLIGHTS && remaining > 0) {
      const match = matches[shown++];
      if (compact && tail === null && MAX_PREVIEW_UNITS - remaining >= previewMetrics.columns)
        tail = "";
      const range = match.range.start?.column != null ? match.range : Range.fromObject(match.range);
      // When the previous match ended on an earlier line than this one,
      // `prevMatchEnd - match.lineTextOffset` is negative; the Math.max clamp
      // then correctly slices this match's prefix from the start of its line.
      const prefixStart = Math.max(0, prevMatchEnd - match.lineTextOffset);
      const matchStart = range.start.column - match.lineTextOffset;

      const prefix = excerpt(
        match.lineText.slice(prefixStart, matchStart),
        match.lineText.length <= MAX_PREVIEW_UNITS && !replacePattern
          ? remaining
          : Math.floor(remaining / 2),
        true,
      );
      if (tail !== null) appendToTail(prefix);
      else if (prefix) subnodes.push(prefix);
      remaining -= prefix.length;

      const replacementText =
        replacePattern && match.sourceIndex != null
          ? (uniformReplacement ?? expandReplacement?.(match.sourceIndex, replacePattern) ?? "")
          : "";

      const text = excerpt(match.matchText, Math.max(0, remaining));
      highlight(text, replacementText ? "match highlight-error" : "match highlight-info");
      remaining -= text.length;
      if (replacementText && remaining > 0) {
        const replacement = excerpt(replacementText, remaining);
        highlight(replacement, "replacement highlight-success");
        remaining -= replacement.length;
      }
      prevMatchEnd = range.end.column;
    }

    if (tail) subnodes.push(tail);
    const omitted = matches.length - shown;
    if (omitted) {
      subnodes.push(
        $.span(
          { className: "text-subtle" },
          " … (" + omitted + " more " + pluralize(omitted, "match", "matches") + ")",
        ),
      );
    } else {
      const last = matches[shown - 1];
      subnodes.push(
        excerpt(last.lineText.slice(prevMatchEnd - last.lineTextOffset), Math.max(0, remaining)),
      );
    }
    // Keep the full set of advances when the offscreen text becomes one
    // run. Otherwise restoring bold hits at rest moves the scrollbar edge.
    const props = { className: "preview" };
    if (tail) {
      const difference = tailWidth - Math.ceil(tail.length * previewMetrics.advance);
      if (difference) props.style = { paddingRight: difference / UNITS_PER_PIXEL + "px" };
    }
    return $.span(props, subnodes);
  }

  render() {
    return $.li(
      {
        className: [
          "list-item",
          "match-row",
          this.props.isSelected ? "selected" : "",
          this.props.rowData.separator ? "separator" : "",
        ]
          .join(" ")
          .trim(),
        dataset: {
          filePath: this.props.groupData.filePath,
          matchLineNumber: this.props.rowData.lineNumber,
        },
      },
      $.span({ className: "line-number text-subtle" }, this.props.rowData.lineNumber + 1),
      this.previewNode,
    );
  }
}

class ContextRowView {
  constructor({ rowData, groupData, isSelected }) {
    const props = { rowData, groupData, isSelected };
    this.props = Object.assign({}, props);

    etch.initialize(this);
  }

  destroy() {
    return etch.destroy(this);
  }

  update({ rowData, groupData, isSelected }) {
    const props = { rowData, groupData, isSelected };

    if (!isEqual(props, this.props)) {
      this.props = Object.assign({}, props);
      etch.update(this);
    }
  }

  render() {
    return $.li(
      {
        className: ["list-item", "context-row", this.props.rowData.separator ? "separator" : ""]
          .join(" ")
          .trim(),
        dataset: {
          filePath: this.props.groupData.filePath,
          matchLineNumber: this.props.rowData.matchLineNumber,
        },
      },
      $.span({ className: "line-number text-subtle" }, this.props.rowData.lineNumber + 1),
      $.span(
        { className: "preview" },
        $.span({}, excerpt(this.props.rowData.line, MAX_PREVIEW_UNITS)),
      ),
    );
  }
}

function getRowViewType(row) {
  if (row instanceof ResultPathRow) {
    return ResultPathRowView;
  }
  if (row instanceof MatchRow) {
    return MatchRowView;
  }
  if (row instanceof LeadingContextRow) {
    return ContextRowView;
  }
  if (row instanceof TrailingContextRow) {
    return ContextRowView;
  }
  assert(false);
}

function rowProps({ row, isSelected, replacePattern }, previewMetrics) {
  const { group, data } = row;
  const provider = group.result?.sourceResult;
  // Only the provider knows whether all entries have the same replacement.
  // Recheck each newly presented row, including when offscreen runs return.
  const uniformReplacement =
    replacePattern &&
    data.matches?.length > 1 &&
    typeof provider?.previewUniformReplacement === "function"
      ? provider.previewUniformReplacement(replacePattern)
      : undefined;
  return {
    rowData: { ...data },
    groupData: { ...group.data },
    isSelected,
    replacePattern,
    previewMetrics,
    uniformReplacement,
    expandReplacement: group.expandReplacement,
  };
}

module.exports = class ResultRowView {
  static hasDynamicPreview(row) {
    return row instanceof MatchRow;
  }

  // A dense preview has many individually styled spans. Etch can patch
  // their text in place if its row is fully rebound before the next paint.
  static canRecycle(row) {
    return row instanceof MatchRow && row.data.matches.length >= 8;
  }

  static hasDensePreview(row) {
    return row instanceof MatchRow && row.data.matches.length >= DENSE_PREVIEW_MATCHES;
  }

  // Probe the actual preview font once per burst. Proportional fonts,
  // tracking and a change of advance in bold need the full inline layout.
  static previewMetrics(port) {
    const sample = port.querySelector(".match-row .preview");
    if (!sample) return;
    const document = port.ownerDocument;
    const style = document.defaultView.getComputedStyle(sample);
    if (style.letterSpacing !== "normal" || style.direction !== "ltr") return false;
    const context = document.createElement("canvas").getContext("2d");
    if (!context) return false;
    const font = style.fontSize + " " + style.fontFamily;
    context.font = font;
    const column = context.measureText("0").width;
    if (
      !column ||
      context.measureText("i").width !== column ||
      context.measureText("W").width !== column
    )
      return false;
    context.font = "bold " + font;
    if (context.measureText("0").width !== column) return false;
    // Leave room for fractional glyph metrics and the end of a word.
    return {
      columns: Math.max(128, Math.ceil(port.clientWidth / column) + 32),
      advance: column * UNITS_PER_PIXEL,
    };
  }

  constructor({ item, previewMetrics }) {
    this.props = rowProps(item, previewMetrics);
    this.rowViewType = getRowViewType(item.row);

    etch.initialize(this);
  }

  destroy() {
    return etch.destroy(this);
  }

  update({ item, previewMetrics }) {
    this.props = rowProps(item, previewMetrics);
    this.rowViewType = getRowViewType(item.row);
    etch.updateSync(this);
  }

  render() {
    return $(this.rowViewType, this.props);
  }
};
