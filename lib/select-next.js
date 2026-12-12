const { CompositeDisposable, Range } = require("lumine");
const { escapeRegExp } = require("./helpers");
const {
  getSelectionText,
  assertSelectionQueryBudget,
  assertWordQueryBudget,
  MAX_OCCURRENCE_SELECTIONS,
  reportQueryError,
} = require("./selection-query");

// Find and select the next occurrence of the currently selected text.
//
// The word under the cursor will be selected if the selection is empty.
module.exports = class SelectNext {
  constructor(editor) {
    this.editor = editor;
    this.selectionRanges = [];
  }

  runQueryAction(callback) {
    try {
      return callback();
    } catch (error) {
      reportQueryError(error);
      return false;
    }
  }

  findAndSelectNext() {
    return this.runQueryAction(() => {
      if (this.editor.getLastSelection().isEmpty()) this.selectWord();
      else return this.selectNextOccurrence();
    });
  }

  findAndSelectAll() {
    return this.runQueryAction(() => {
      const word = this.editor.getLastSelection().isEmpty() ? this.selectWord() : undefined;
      return this.selectAllOccurrences(word);
    });
  }

  undoLastSelection() {
    this.updateSavedSelections();

    if (this.selectionRanges.length < 1) {
      return;
    }

    if (this.selectionRanges.length > 1) {
      this.selectionRanges.pop();
      this.editor.setSelectedBufferRanges(this.selectionRanges);
    } else {
      this.editor.clearSelections();
    }

    return this.editor.scrollToCursorPosition({ mode: "nearest" });
  }

  skipCurrentSelection() {
    return this.runQueryAction(() => {
      this.updateSavedSelections();
      if (!this.selectionRanges.length) return;
      if (this.selectionRanges.length > 1) {
        // Validate both ranges before changing the selections. The surviving
        // selection supplies the query, which may differ from the skipped one.
        const buffer = this.editor.getBuffer();
        assertSelectionQueryBudget(buffer, this.editor.getSelectedBufferRange());
        assertSelectionQueryBudget(buffer, this.selectionRanges.at(-2));
        const lastSelection = this.selectionRanges.pop();
        this.editor.setSelectedBufferRanges(this.selectionRanges);
        return this.selectNextOccurrence(lastSelection.end);
      }
      this.selectNextOccurrence();
      this.selectionRanges.shift();
      if (this.selectionRanges.length)
        return this.editor.setSelectedBufferRanges(this.selectionRanges);
    });
  }

  selectWord() {
    assertWordQueryBudget(this.editor, true);
    this.editor.selectWordsContainingCursors();
    const lastSelection = this.editor.getLastSelection();
    const text = getSelectionText(this.editor);
    if ((this.wordSelected = this.isWordSelected(lastSelection, text))) {
      const disposables = new CompositeDisposable();
      const clearWordSelected = () => {
        this.wordSelected = null;
        return disposables.dispose();
      };
      disposables.add(lastSelection.onDidChangeBufferRange(clearWordSelected));
      disposables.add(lastSelection.onDidDestroy(clearWordSelected));
    }
    return text;
  }

  selectAllOccurrences(word) {
    const ranges = new Map(
      this.editor.getSelectedBufferRanges().map((range) => [range.toString(), range]),
    );
    let tooMany = ranges.size > MAX_OCCURRENCE_SELECTIONS;
    if (!tooMany) {
      const scan = this.createOccurrenceScanner(word);
      scan([[0, 0], this.editor.getEofBufferPosition()], ({ range, stop }) => {
        ranges.set(range.toString(), range);
        if (ranges.size > MAX_OCCURRENCE_SELECTIONS) {
          tooMany = true;
          stop();
        }
      });
    }
    if (tooMany)
      throw Object.assign(new Error("Too many occurrences to create selections."), {
        detail: `At most ${MAX_OCCURRENCE_SELECTIONS} occurrence selections can be created at once. Find and Replace All still process every match.`,
      });
    this.editor.setSelectedBufferRanges([...ranges.values()], { autoscroll: false });
    this.selectionRanges = this.editor.getSelectedBufferRanges();
    return this.editor.scrollToCursorPosition({ mode: "nearest" });
  }

  selectNextOccurrence(start = this.editor.getSelectedBufferRange().end) {
    const scan = this.createOccurrenceScanner();
    let match;
    const takeFirst = ({ range, stop }) => {
      match = range;
      stop();
    };
    scan([start, this.editor.getEofBufferPosition()], takeFirst);
    if (!match) scan([[0, 0], this.editor.getSelections()[0].getBufferRange().start], takeFirst);
    if (match) return this.addSelection(match);
  }

  addSelection(range) {
    const reversed = this.editor.getLastSelection().isReversed();
    const selection = this.editor.addSelectionForBufferRange(range, {
      reversed,
    });
    return this.updateSavedSelections(selection);
  }

  createOccurrenceScanner(text = getSelectionText(this.editor)) {
    const pattern = new RegExp(escapeRegExp(text), "g");
    if (!this.wordSelected)
      return (range, callback) => this.editor.scanInBufferRange(pattern, range, callback);
    const buffer = this.editor.getBuffer();
    const source = buffer.getTextSnapshot();
    const extra = escapeRegExp(
      this.nonWordCharactersAt(this.editor.getSelectedBufferRange().start),
    ).replace(/-/g, "\\-");
    const prefix = new RegExp(`[ \t${extra}]`);
    const suffix = new RegExp(`[\\s${extra}]`);
    // Search the literal itself, then inspect only its adjacent code units.
    // This retains custom word boundaries without a multiline regexp input.
    return (range, callback) =>
      this.editor.scanInBufferRange(pattern, range, (result) => {
        const candidate = result.range;
        const start = source.offsetAt(candidate.start),
          end = source.offsetAt(candidate.end);
        if (candidate.start.column !== 0 && !prefix.test(source.slice(start - 1, start))) return;
        if (
          candidate.end.column !== buffer.lineLengthForRow(candidate.end.row) &&
          !suffix.test(source.slice(end, end + 1))
        )
          return;
        return callback(result);
      });
  }

  updateSavedSelections(selection = null) {
    const selections = this.editor.getSelections();
    if (selections.length < 3) {
      this.selectionRanges = [];
    }
    if (this.selectionRanges.length === 0) {
      return Array.from(selections).map((s) => this.selectionRanges.push(s.getBufferRange()));
    } else if (selection) {
      const selectionRange = selection.getBufferRange();
      if (this.selectionRanges.some((existingRange) => existingRange.isEqual(selectionRange))) {
        return;
      }
      return this.selectionRanges.push(selectionRange);
    }
  }

  nonWordCharactersAt(position) {
    return lumine.config.get("editor.nonWordCharacters", {
      scope: this.editor.scopeDescriptorForBufferPosition(position),
    });
  }

  isNonWordCharacter(character, position) {
    const nonWordCharacters = this.nonWordCharactersAt(position);
    return new RegExp(`[ \t${escapeRegExp(nonWordCharacters).replace(/-/g, "\\-")}]`).test(
      character,
    );
  }

  isNonWordCharacterToTheLeft(selection) {
    const selectionStart = selection.getBufferRange().start;
    const range = Range.fromPointWithDelta(selectionStart, 0, -1);
    return this.isNonWordCharacter(this.editor.getTextInBufferRange(range), selectionStart);
  }

  isNonWordCharacterToTheRight(selection) {
    const selectionEnd = selection.getBufferRange().end;
    const range = Range.fromPointWithDelta(selectionEnd, 0, 1);
    return this.isNonWordCharacter(this.editor.getTextInBufferRange(range), selectionEnd);
  }

  isWordSelected(selection, text) {
    const selectionRange = selection.getBufferRange();
    if (selectionRange.isSingleLine()) {
      const lineRange = this.editor.bufferRangeForBufferRow(selectionRange.start.row);
      const nonWordCharacterToTheLeft =
        selectionRange.start.isEqual(lineRange.start) ||
        this.isNonWordCharacterToTheLeft(selection);
      const nonWordCharacterToTheRight =
        selectionRange.end.isEqual(lineRange.end) || this.isNonWordCharacterToTheRight(selection);
      const containsOnlyWordCharacters = !this.isNonWordCharacter(text, selectionRange.start);

      return nonWordCharacterToTheLeft && nonWordCharacterToTheRight && containsOnlyWordCharacters;
    } else {
      return false;
    }
  }
};
