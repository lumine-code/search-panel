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
  constructor(editor, subscriptions) {
    this.editor = editor;
    this.subscriptions = subscriptions;
    this.merge = null;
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
    this.removeOccurrence(this.currentMerge());
    return this.editor.scrollToCursorPosition({ mode: "nearest" });
  }

  skipCurrentSelection() {
    return this.runQueryAction(() => {
      const merge = this.currentMerge();
      if (merge || this.editor.hasMultipleCursors()) {
        // Validate both ranges before changing the selections. The surviving
        // selection supplies the query, which may differ from the skipped one.
        const buffer = this.editor.getBuffer();
        const lastSelection = this.editor.getSelectedBufferRange();
        const surviving = merge
          ? merge.ranges.at(-1)
          : this.editor.getSelections().at(-2).getBufferRange();
        assertSelectionQueryBudget(buffer, lastSelection);
        assertSelectionQueryBudget(buffer, surviving);
        this.removeOccurrence(merge);
        return this.selectNextOccurrence(merge?.end ?? lastSelection.end);
      }
      this.selectNextOccurrence();
      if (this.editor.hasMultipleCursors())
        return this.editor.setSelectedBufferRange(this.editor.getSelectedBufferRange());
    });
  }

  selectWord() {
    assertWordQueryBudget(this.editor, true);
    this.merge = null;
    this.editor.selectWordsContainingCursors();
    const lastSelection = this.editor.getLastSelection();
    const text = getSelectionText(this.editor);
    if ((this.wordSelected = this.isWordSelected(lastSelection, text))) {
      const disposables = new CompositeDisposable();
      const clearWordSelected = () => {
        this.wordSelected = null;
        this.subscriptions?.remove(disposables);
        return disposables.dispose();
      };
      disposables.add(lastSelection.onDidChangeBufferRange(clearWordSelected));
      disposables.add(lastSelection.onDidDestroy(clearWordSelected));
      this.subscriptions?.add(disposables);
    }
    return text;
  }

  selectAllOccurrences(word) {
    const ranges = new Map();
    for (const range of this.editor.getSelectedBufferRanges()) ranges.set(range.toString(), range);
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
    this.merge = null;
    this.editor.setSelectedBufferRanges([...ranges.values()], { autoscroll: false });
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
    if (!match) {
      const first = this.editor.hasMultipleCursors()
        ? this.editor.getSelections()[0]
        : this.editor.getLastSelection();
      scan([[0, 0], first.getBufferRange().start], takeFirst);
    }
    if (match) this.addOccurrence(match);
  }

  addOccurrence(match) {
    const editor = this.editor;
    const overlapping =
      editor.hasMultipleCursors() &&
      editor.selectionIntersectsBufferRange(match, { forMerge: true });
    // An ordinary addition can be undone by removing the last selection.
    // A merge can replace several earlier selections anywhere in creation order.
    const ranges = overlapping ? editor.getSelectedBufferRanges() : null;
    const directions =
      overlapping && editor.getSelections().map((selection) => selection.isReversed());
    const revision = editor.getBuffer().getTextRevision();
    editor.addSelectionForBufferRange(match, { reversed: editor.getLastSelection().isReversed() });
    if (
      ranges &&
      editor.getBuffer().getTextRevision() === revision &&
      !editor.hasSelectedBufferRanges(ranges)
    ) {
      this.merge = {
        ranges,
        directions,
        revision,
        end: match.end,
        count: editor.getCursorCount(),
        additions: 0,
        current: editor.captureSelectionState(),
      };
    } else if (!overlapping && this.merge) {
      this.merge.additions++;
    }
  }

  currentMerge() {
    const merge = this.merge;
    if (!merge) return;
    if (
      merge.revision === this.editor.getBuffer().getTextRevision() &&
      this.editor.getCursorCount() === merge.count + merge.additions
    ) {
      // Only additions made by this command can sit above the saved merge.
      if (merge.additions) return;
      if (merge.current()) return merge;
    }
    this.merge = null;
  }

  removeOccurrence(merge) {
    if (!merge) {
      if (this.merge) this.merge.additions--;
      if (this.editor.hasMultipleCursors()) this.editor.getLastSelection().destroy();
      else this.editor.clearSelections();
      return;
    }
    const { ranges, directions } = merge;
    this.merge = null;
    this.editor.setSelectedBufferRanges(ranges, { autoscroll: false });
    const selections = this.editor.getSelections();
    for (let index = 0; index < selections.length; index++) {
      const reversed = directions[index];
      if (selections[index].isReversed() !== reversed)
        selections[index].setBufferRange(ranges[index], { reversed, autoscroll: false });
    }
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
