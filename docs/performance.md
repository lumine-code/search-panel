# Measuring search-panel

Run each workload separately in a development checkout with the package dependencies installed. From the sibling `lumine` repository on Windows, leave `CI` unset and use the checkout's Electron runner.

```powershell
$env:CI = $null
$env:LUMINE_DEV_MODE = '1'
$env:LUMINE_RESOURCE_PATH = (Get-Location).Path
node script/test-renderer.js ../search-panel/benchmark/live.test.js
node script/test-renderer.js ../search-panel/benchmark/preview.test.js
node script/test-renderer.js ../search-panel/benchmark/project.test.js
node script/test-renderer.js ../search-panel/benchmark/scroll.test.js
```

| Record           | Workload                                                                      | What to compare                                                                                                                                               |
| ---------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SEARCH_LIVE`    | Extend a literal and delete its suffix in three document sizes.               | Time to a current count, updated marker width and visible highlight. Check frames with a blank counter or missing highlights.                                 |
| `SEARCH_PREVIEW` | Type 24 replacement drafts over 64 matches per line from a real project scan. | Compare per-match expansions and uniform previews separately for literal and capture-dependent replacements. Check the final text, scroll position and width. |
| `SEARCH_PROJECT` | Update a large file repeatedly, then remove groups from an 8,000-file result. | Compare group rebuilds, synchronous time and time through layout while the selected result and first visible row differ.                                      |
| `SEARCH_SCROLL`  | Scroll through varying match densities and reverse direction.                 | Compare layout time, inserted nodes, frame gaps and width after the full decorations return.                                                                  |

Use the same Core revision, package dependencies and viewport for paired runs. The optional uniform preview requires a Core build that exposes `previewUniformReplacement` on scan results. With older builds the package expands each match separately. Frame intervals measure renderer callbacks. They do not measure display presentation. Keep timing thresholds out of the functional suite.
