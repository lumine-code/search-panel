# search-panel

Find and replace within buffers and across the project.

Fork of [pulsar-edit/pulsar](https://github.com/pulsar-edit/pulsar) (`packages/find-and-replace`).

## Features

- **Buffer search**: find, highlight, and navigate matches in the active editor.
- **Project search**: search and replace across the project with ripgrep or scandal.
- **In-place replace**: replace matches without a full buffer refresh.
- **Search options**: toggle regex, case sensitivity, whole word, within-selection, and whether project searches include ignored names or VCS-ignored paths.
- **Multiple selections**: select matching ranges to edit them simultaneously.
- **Search adapters**: search custom pane items such as data grids when they expose an adapter.
- **Scrollbar markers**: shows the search results on the scrollbar and minimap via the marker hub.

Only In Selection keeps the chosen ranges while navigating, copying results, replacing and undoing edits. Choosing a different nonempty selection updates the scope on the next search. Turning the option off or switching documents releases that scope.

Project search shortens long previews and highlights up to 64 matches per line. Open a result to inspect the full line. Replace All still uses every match in the search results.

![Find occurrences of a symbol in the current file.](.github/demo.png)

## Installation

To install `search-panel` search for it in the Install pane of the Lumine settings, or run the command `lumine --install lumine-code/search-panel`.

## Commands

Commands available in `lumine-workspace`:

- `search-panel:show`: show the buffer find panel,
- `search-panel:toggle`: toggle the buffer find panel,
- `search-panel:show-replace`: show the buffer find panel focused on replace,
- `search-panel:project-show`: show the project find panel,
- `search-panel:project-toggle`: toggle the project find panel,
- `search-panel:project-show-in-current-directory`: search within the selected directory,
- `search-panel:find-next`: find the next match,
- `search-panel:find-previous`: find the previous match,
- `search-panel:find-all`: find all matches,
- `search-panel:find-next-selected`: use the selection and find the next match,
- `search-panel:find-previous-selected`: use the selection and find the previous match,
- `search-panel:use-selection-as-find-pattern`: set the find pattern from the selection,
- `search-panel:use-selection-as-replace-pattern`: set the replace pattern from the selection,
- `search-panel:replace-next`: replace the current match and advance,
- `search-panel:replace-previous`: replace the current match and step back,
- `search-panel:replace-current`: replace the current match in place,
- `search-panel:replace-all`: replace every match,
- `search-panel:clear-history`: clear the find and replace history,
- `search-panel:clear`: clear the search results and fields.

Commands available in `lumine-text-editor:not([mini])`:

- `search-panel:select-next`: select the next match,
- `search-panel:select-all`: select all matches,
- `search-panel:select-skip`: skip the current match and select the next,
- `search-panel:select-undo`: undo the last match selection.

Commands available in `.search-panel`:

- `search-panel:confirm`: run the buffer search,
- `search-panel:show-previous`: recall the previous find entry,
- `search-panel:focus-next`: move focus to the next field,
- `search-panel:focus-previous`: move focus to the previous field,
- `search-panel:toggle-regex-option`: toggle the regular-expression option,
- `search-panel:toggle-case-option`: toggle the case-sensitivity option,
- `search-panel:toggle-selection-option`: toggle the within-selection option,
- `search-panel:toggle-whole-word-option`: toggle the whole-word option.

Commands available in `.search-panel-project`:

- `search-panel:project-confirm`: run the project search,
- `search-panel:project-replace-all`: replace every project match,
- `search-panel:project-toggle-regex-option`: toggle the regular-expression option,
- `search-panel:project-toggle-case-option`: toggle the case-sensitivity option,
- `search-panel:project-toggle-whole-word-option`: toggle the whole-word option,
- `search-panel:project-toggle-include-ignored-names-option`: include names excluded by the core and package ignore lists,
- `search-panel:project-toggle-include-vcs-ignored-paths-option`: include paths excluded by repository ignore rules,
- `search-panel:focus-next`: move focus to the next field,
- `search-panel:focus-previous`: move focus to the previous field.

Commands available in `.results-view`:

- `search-panel:open-in-new-tab`: open the selected result in a new tab,
- `search-panel:copy-path`: copy the selected result's file path.

## Customization

Both find panels share a `search-panel` root class (`search-panel-editor` and `search-panel-project` mark the buffer and project panels). Restyle them in your `styles.css`:

```css
.search-panel {
  .editor-container .editor {
    font-style: italic;
  }
}
```

## Services

- `tree-view.sorting`: consumed to order file groups after a project search or when you choose Sort by File.
- [`search.control`](docs/search.control.md): provided to expose find options, panel visibility controls, and programmatic search triggers.
- `marker.layer`: provided to draw the search results on the editor's overview maps (scrollbar, minimap).
- `autocomplete.watch-editor`: consumed to enable autocompletion in the find fields.
- [`search.adapter`](docs/search.adapter.md): consumed to let non-editor pane items be searched through the buffer find panel.
- `tree-view.selection`: consumed to limit project search to the clicked Tree View directory or selected directories.

## Contributing

Got ideas to make this package better, found a bug, or want to help add new features? Just drop your thoughts on GitHub. Any feedback is welcome!
