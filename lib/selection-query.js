// A field seed is optional UI input, not the extent of a search. Never read a
// whole selection just to discover that it cannot be used as that input.
const MAX_SELECTION_QUERY_UNITS = 64 * 1024;
const MAX_OCCURRENCE_SELECTIONS = 2000;

function selectionQueryError() {
  return Object.assign(new Error("The selection is too large for a search field."), {
    code: "ERR_SELECTION_QUERY_TOO_LARGE",
    detail:
      "Use a shorter selection to fill this field. Searching within the full selection remains available.",
  });
}

function assertSelectionQueryBudget(buffer, range) {
  const { start, end } = range;
  let length;
  if (buffer?.getTextLengthInRange) length = buffer.getTextLengthInRange(range);
  else if (buffer?.characterIndexForPosition)
    length = buffer.characterIndexForPosition(end) - buffer.characterIndexForPosition(start);
  else if (start.row === end.row) length = end.column - start.column;
  if (length > MAX_SELECTION_QUERY_UNITS) throw selectionQueryError();
}

// Adapters may only expose a string getter. Use range metadata when available
// and retain their argument-free getter contract.
function adapterSelectionText(subject, singleLine) {
  const range = subject.getSelectedBufferRange?.();
  if (range?.start && range?.end) {
    if (singleLine && range.start.row !== range.end.row) return "";
    assertSelectionQueryBudget(subject.getBuffer?.(), range);
  }
  const text = subject.getSelectedText();
  if (text.length > MAX_SELECTION_QUERY_UNITS) return null;
  return singleLine && text.includes("\n") ? "" : text;
}

function getSelectionText(subject, { singleLine = false, automatic = false } = {}) {
  if (!subject?.getSelectedText) return "";
  try {
    const text = lumine.workspace.isTextEditor(subject)
      ? subject.getSelectedText({ singleLine, maxLength: MAX_SELECTION_QUERY_UNITS })
      : adapterSelectionText(subject, singleLine);
    if (text !== null) return text;
    if (automatic) return "";
    throw selectionQueryError();
  } catch (error) {
    // A failed optional seed must not stop the panel from opening.
    if (automatic) return "";
    throw error;
  }
}

function assertWordQueryBudget(subject, allCursors = false) {
  const buffer = subject?.getBuffer?.();
  const positions = allCursors
    ? subject.getCursorBufferPositions()
    : [subject?.getCursorBufferPosition?.()];
  let previousRow;
  for (const position of positions) {
    if (!position || position.row === previousRow) continue;
    previousRow = position.row;
    if (buffer?.lineLengthForRow(position.row) > MAX_SELECTION_QUERY_UNITS)
      throw Object.assign(new Error("The current line is too large for automatic word lookup."), {
        code: "ERR_SELECTION_QUERY_TOO_LARGE",
        detail: "Select a shorter exact text fragment, then search for that selection.",
      });
  }
}

function getWordText(subject) {
  assertWordQueryBudget(subject);
  const text = subject?.getWordUnderCursor?.() ?? "";
  if (text.length > MAX_SELECTION_QUERY_UNITS) throw selectionQueryError();
  return text;
}

function reportQueryError(error, view) {
  view?.setErrorMessage(error.message);
  lumine.notifications.addWarning("Unable to use the search selection", {
    detail: error.detail ? `${error.message}\n\n${error.detail}` : error.message,
    dismissable: true,
  });
}

module.exports = {
  MAX_SELECTION_QUERY_UNITS,
  MAX_OCCURRENCE_SELECTIONS,
  getSelectionText,
  getWordText,
  assertSelectionQueryBudget,
  assertWordQueryBudget,
  reportQueryError,
};
