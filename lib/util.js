const { pluralize } = require("./helpers");

let escapeNode = null;

function escapeHtml(str) {
  if (!escapeNode) {
    escapeNode = document.createElement("div");
  }
  escapeNode.textContent = str;
  return escapeNode.innerHTML;
}

function escapeRegex(str) {
  return str.replace(/[.?*+^$[\]\\(){}|]/g, (match) => "\\" + match);
}

function sanitizePattern(pattern) {
  pattern = escapeHtml(pattern);
  return pattern.replace(/\r\n?|\n/g, "\\n").replace(/\t/g, "\\t");
}

function getReplacementResultsMessage({
  findPattern,
  replacePattern,
  replacedPathCount,
  replacementCount,
}) {
  if (replacedPathCount) {
    return `<span class="text-highlight">Replaced <span class="highlight-error">${sanitizePattern(
      findPattern,
    )}</span> with <span class="highlight-success">${sanitizePattern(
      replacePattern,
    )}</span> ${replacementCount} ${pluralize(
      replacementCount,
      "time",
    )} in ${replacedPathCount} ${pluralize(replacedPathCount, "file")}</span>`;
  } else {
    return '<span class="text-highlight">Nothing replaced</span>';
  }
}

function getSearchResultsMessage(results) {
  if (results?.findPattern != null) {
    const { findPattern, matchCount, pathCount, replacedPathCount, searchErrors } = results;
    if (matchCount) {
      const count = `${matchCount} ${pluralize(
        matchCount,
        "result",
      )} found in ${pathCount} ${pluralize(pathCount, "file")}`;
      return searchErrors?.length ? `${count} (search incomplete)` : count;
    } else if (searchErrors?.length) {
      return "Search incomplete";
    } else {
      return `No ${
        replacedPathCount != null ? "more " : ""
      }results found for '${sanitizePattern(findPattern)}'`;
    }
  } else {
    return "";
  }
}

function showIf(condition) {
  if (condition) {
    return null;
  } else {
    return { display: "none" };
  }
}

function capitalize(str) {
  if (str === "") return "";
  return str[0].toUpperCase() + str.toLowerCase().slice(1);
}

function titleize(str) {
  return str.toLowerCase().replace(/(?:^|\s)\S/g, (capital) => capital.toUpperCase());
}

function preserveCase(text, reference) {
  // If replaced text is capitalized (strict) like a sentence, capitalize replacement
  if (reference === capitalize(reference.toLowerCase())) {
    return capitalize(text);
  }
  // If replaced text is titleized (i.e., each word start with an uppercase), titleize replacement
  else if (reference === titleize(reference.toLowerCase())) {
    return titleize(text);
  }
  // If replaced text is uppercase, uppercase replacement
  else if (reference === reference.toUpperCase()) {
    return text.toUpperCase();
  }
  // If replaced text is lowercase, lowercase replacement
  else if (reference === reference.toLowerCase()) {
    return text.toLowerCase();
  } else {
    return text;
  }
}

// Either grammar can be unavailable while a window is still loading packages.
// Regex matching does not depend on syntax highlighting.
function updateSearchGrammars(findEditor, replaceEditor, useRegex) {
  const { grammars } = lumine;
  function assign(editor, scope) {
    if (useRegex && grammars.assignLanguageMode(editor, scope)) return;
    if (!grammars.assignLanguageMode(editor, "text.plain"))
      grammars.assignLanguageMode(editor, null);
  }
  assign(findEditor, "source.regexp");
  assign(replaceEditor, "source.regexp.replacement");
}

function setOptionButtonState(button, selected) {
  const pressed = String(Boolean(selected));
  if (button.ariaPressed !== pressed) button.ariaPressed = pressed;
  button.classList.toggle("selected", Boolean(selected));
}

// Focusing the editor host blurs its already focused input and redirects
// focus back to it. Keep the input (and its composition) live on repeats.
function focusField(editor) {
  const element = editor.getElement();
  if (!element.hasFocus()) element.focus();
}

function selectField(editor, seed) {
  const buffer = editor.getBuffer();
  if (seed && (buffer.getLength() !== seed.length || editor.getText() !== seed))
    editor.setText(seed);
  focusField(editor);
  if (
    !editor.isDestroyed() &&
    !buffer.isEmpty() &&
    !editor.hasSelectedBufferRanges([buffer.getRange()])
  )
    editor.selectAll();
}

function didHideSearchPanel(view, workspace) {
  if (lumine.config.get("search-panel.cleanOnHide")) {
    if (!view.findEditor.isEmpty()) view.findEditor.setText("");
    if (!view.replaceEditor.isEmpty()) view.replaceEditor.setText("");
  }
  if (!workspace || view.switchingPanels) return;
  const panel = view.element;
  if (!view.isOtherPanelVisible?.()) workspace.removeAttribute("data-find-visible");
  // Hiding the field can leave focus on the document body. If the user
  // already moved elsewhere, activating the pane would steal that focus
  // and synchronously lay out the document a second time.
  const { activeElement, body } = panel.ownerDocument;
  if (
    !activeElement ||
    activeElement === body ||
    activeElement === workspace ||
    panel.contains(activeElement)
  )
    workspace.focus();
}

module.exports = {
  didHideSearchPanel,
  focusField,
  selectField,
  setOptionButtonState,
  updateSearchGrammars,
  escapeHtml,
  escapeRegex,
  sanitizePattern,
  getReplacementResultsMessage,
  getSearchResultsMessage,
  showIf,
  preserveCase,
};
