const { Range } = require("lumine");

class LeadingContextRow {
  constructor(rowGroup, line, separator, matchLineNumber, rowOffset) {
    this.group = rowGroup;
    this.rowOffset = rowOffset;
    // props
    this.data = {
      separator,
      line,
      lineNumber: matchLineNumber - rowOffset,
      matchLineNumber,
    };
  }
}

class TrailingContextRow {
  constructor(rowGroup, line, separator, matchLineNumber, rowOffset) {
    this.group = rowGroup;
    this.rowOffset = rowOffset;
    // props
    this.data = {
      separator,
      line,
      lineNumber: matchLineNumber + rowOffset,
      matchLineNumber,
    };
  }
}

class ResultPathRow {
  constructor(rowGroup) {
    this.group = rowGroup;
    // props
    this.data = {
      separator: false,
    };
  }
}

class MatchRow {
  constructor(rowGroup, separator, lineNumber, matches) {
    this.group = rowGroup;
    // props
    this.data = {
      separator,
      lineNumber,
      matchLineNumber: lineNumber,
      matches,
    };
  }
}

class ResultRowGroup {
  constructor(result, findOptions, collapsed = false) {
    this.data = { isCollapsed: collapsed };
    this.setResult(result);
    if (!collapsed) this.generateRows(findOptions);
  }

  setResult(result) {
    // The file heading outlives individual scans of this file. Keep its
    // identity while replacing the matches and refreshing the count.
    if (this.data.filePath !== result.filePath || !this.collapsedRows)
      this.collapsedRows = [new ResultPathRow(this)];
    this.result = result;
    this.expandReplacement = result.sourceResult?.previewReplacement?.bind(result.sourceResult);
    this.data = {
      filePath: result.filePath,
      matchCount: result.matchCount,
      isCollapsed: this.data.isCollapsed,
    };
    this.rows = this.collapsedRows;
  }

  generateRows({ leadingContextLineCount, trailingContextLineCount }) {
    if (
      this.rows !== this.collapsedRows &&
      this.leadingContextLineCount === leadingContextLineCount &&
      this.trailingContextLineCount === trailingContextLineCount
    )
      return;
    this.leadingContextLineCount = leadingContextLineCount;
    this.trailingContextLineCount = trailingContextLineCount;
    const rows = [this.collapsedRows[0]];
    const append = (row) => {
      const previous = rows.at(-1).data.lineNumber;
      row.data.separator = previous != null && row.data.lineNumber > previous + 1;
      rows.push(row);
    };

    // Emit each line once, giving the previous match first claim on any
    // overlapping context. Multiple hits on one line share a single row.
    let previousLine;
    let previousRow;
    let trailing = [];
    const appendTrailing = (space) => {
      const count = Math.min(trailingContextLineCount, trailing.length, space);
      for (let i = 0; i < count; i++)
        append(new TrailingContextRow(this, trailing[i], false, previousLine, i + 1));
      return count;
    };
    for (const match of this.result.matches) {
      const line = match.range.start?.row ?? Range.fromObject(match.range).start.row;
      if (line === previousLine) {
        previousRow.data.matches.push(match);
      } else {
        if (leadingContextLineCount || trailingContextLineCount) {
          const space = previousLine == null ? Infinity : Math.max(0, line - previousLine - 1);
          const remaining = space - appendTrailing(space);
          const leading = match.leadingContextLines;
          const count = Math.min(leadingContextLineCount, leading.length, remaining);
          for (let i = count; i > 0; i--)
            append(new LeadingContextRow(this, leading[leading.length - i], false, line, i));
        }
        previousLine = line;
        previousRow = new MatchRow(this, false, line, [match]);
        append(previousRow);
      }
      if (trailingContextLineCount) trailing = match.trailingContextLines;
    }
    if (trailingContextLineCount) appendTrailing(Infinity);
    this.rows = rows;
  }

  displayedRows() {
    return this.data.isCollapsed ? this.collapsedRows : this.rows;
  }
}

module.exports = {
  LeadingContextRow,
  TrailingContextRow,
  ResultPathRow,
  MatchRow,
  ResultRowGroup,
};
