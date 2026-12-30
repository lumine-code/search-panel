# search.control

Drives the find and replace panels from another package: read the options, show or hide the panels, trigger a search, and follow the results.

|             |                                                       |
| ----------- | ----------------------------------------------------- |
| Version     | `2.0.0`                                               |
| Provided by | `provideSearchControl()` returning the control object |
| Consumed by | `consumeSearchControl(search)`                        |
| Owner       | `search-panel` (bundled)                              |

Read-and-drive, not replace: this controls the panels that exist. To make a _different kind of pane item_ searchable, provide [`search.adapter`](search.adapter.md) instead.

## Registration

In your `package.json`:

```json
{
  "consumedServices": {
    "search.control": {
      "versions": { "^2.0.0": "consumeSearchControl" }
    }
  }
}
```

## Contract

```ts
type SearchControl = {
  // Results
  resultsMarkerLayerForTextEditor(editor: TextEditor): DisplayMarkerLayer;
  getSearchState(window?: EditorWindow): {
    count: number;
    pending: boolean;
    complete: boolean;
    markerCount: number;
    error: Error | null;
  };
  onDidUpdate(callback: (sourceWindow?: EditorWindow) => void, window?: EditorWindow): Disposable;
  onDidChangeCurrentResult(
    callback: (sourceWindow?: EditorWindow) => void,
    window?: EditorWindow,
  ): Disposable;

  // Options
  getFindOptions(window?: EditorWindow): FindOptions | undefined;
  onDidChangeFindOptions(callback: () => void, window?: EditorWindow): Disposable;

  // Visibility
  showFind(window?: EditorWindow): void;
  showReplace(window?: EditorWindow): void;
  showProjectFind(): void;
  hideFind(window?: EditorWindow): void;
  hideProjectFind(): void;
  isFindVisible(window?: EditorWindow): boolean;
  isProjectFindVisible(): boolean;
  onDidChangeFindVisibility(callback: (sourceWindow?: EditorWindow) => void): Disposable;
  onDidChangeFindVisibility(callback: (visible: boolean) => void, window: EditorWindow): Disposable;
  onDidChangeProjectFindVisibility(callback: (visible: boolean) => void): Disposable;

  // Triggers
  search(findPattern: string, options?: object, window?: EditorWindow): Promise<void> | void;
  projectSearch(findPattern: string, pathsPattern?: string): Promise<void>;
};
```

| Group      | Notes                                                                                                                                                               |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Results    | `resultsMarkerLayerForTextEditor` gives the live marker layer of the current matches — this is what a scrollbar overview draws.                                     |
| Options    | `getFindOptions()` returns the live options object, including the pattern, regex and case flags, paths filter, `useCoreIgnoredNames`, and `excludeVcsIgnoredPaths`. |
| Visibility | In the main window, showing one panel hides the other. `showReplace` focuses the replace field.                                                                     |
| Triggers   | `search` uses the active document target in the chosen window. `projectSearch` sets the pattern and path filter and runs a project search.                          |

## Minimal example

```js
module.exports = {
  consumeSearchControl(search) {
    return search.onDidUpdate(() => {
      const editor = lumine.workspace.getActiveTextEditor();
      if (!editor) return;
      const layer = search.resultsMarkerLayerForTextEditor(editor);
      this.drawMarkers(layer.getMarkers().map((m) => m.getStartScreenPosition().row));
    });
  },
};
```

## Behavior

Pass the originating `EditorWindow` to keep a document search in that window. Its commands, service queries, and panel all use the same search target and options. Calls with no window act on the main window. Hiding a document panel restores focus in its own window. Project search is workspace-wide.

An explicit window scopes result and visibility listeners to that window. With no window argument, `onDidUpdate`, `onDidChangeCurrentResult`, and `onDidChangeFindVisibility` continue reporting events from all windows. Their aggregate callbacks receive the auxiliary window for an auxiliary event and `undefined` for the main window. A scoped visibility callback receives the panel's new visibility.

**Several members create the panels as a side effect.** `showFind`, `showReplace`, `showProjectFind`, `search`, `projectSearch`, `onDidChangeFindVisibility`, and `onDidChangeProjectFindVisibility` all build the views if they do not exist yet. The `hide*` and `is*Visible` members do not, and answer `false` for a panel that has never been created. Subscribing to a visibility event therefore materialises a panel — prefer `isFindVisible()` when you only want to read.

`resultsMarkerLayerForTextEditor` returns the layer for that editor whether or not a search is running; it is simply empty when there are no matches. The markers are live, so read positions when you need them.

`onDidUpdate` fires when counts or presented markers change, including when results are cleared. Large-buffer searches and dense live searches can decorate just the viewport and a small reserve. They keep at most 2,000 markers plus the current match. Read `getSearchState()` for the total discovered so far and its `complete` flag. The published search stays `pending` until counting finishes. `search()` resolves when that query finishes or is superseded. Errors appear in the panel and in the returned state accessor.

While a user types a document regex, the panel keeps the last published pattern, count and highlights together until the next draft is ready. Incomplete syntax is reported after typing stops or on an explicit search. Regex searches within selections and custom adapter searches still wait for a pause in typing.

`projectSearch()` uses the same editable path field as Find in Project. Omitting `pathsPattern` retains the current field. Pass `""` to search across all project roots. The promise resolves when the search finishes or is superseded.

The path field accepts comma-separated globs or absolute folders. Search in Folder fills it with the selected absolute paths, using forward slashes and escaping symbols such as commas and brackets with `\`. If the field contains absolute folders, any globs only filter files inside those folders.

Selection-derived field seeds are limited to 65,536 UTF-16 units. Opening Find or Replace skips multiline or oversized editor selections before reading their text and retains the existing field. Explicit selection-seeding commands report oversized input without truncating it, substituting a word, or running the previous query. Automatic word lookup on a row beyond that budget also reports a limit; selecting a shorter exact fragment still works. Searching within a selected range has no corresponding range-size limit. Select All Occurrences follows the same explicit 2,000-selection limit as the find panel and leaves existing selections unchanged when exceeded.

Project discovery options use backend polarity: `useCoreIgnoredNames` applies both `core.ignoredNames` and the additional `search-panel.ignoredNames`, while `excludeVcsIgnoredPaths` applies repository ignore rules. The panel presents their inverses as independent Include Ignored Names and Include VCS-Ignored Paths buttons for the current search; changing either button does not write configuration.

## Teardown

Every `on*` member returns a `Disposable`; collect them and dispose on teardown. The panels belong to `search-panel` — do not destroy them, and do not assume they are gone after you hide them.

## Versioning

`2.0.0` provided, `^2.0.0` consumed. Version 2 separates complete match counts from bounded viewport markers and adds asynchronous search completion. Version 1's promise of one marker per match is no longer provided. Consumers must request `^2.0.0` and use `getSearchState()` for counts.
