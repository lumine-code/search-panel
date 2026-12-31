# Measuring search-panel

Run each workload separately in a development checkout with the package dependencies installed. From the sibling `lumine` repository on Windows, leave `CI` unset and use the checkout's Electron runner.

```powershell
$env:CI = $null
$env:LUMINE_DEV_MODE = '1'
$env:LUMINE_RESOURCE_PATH = (Get-Location).Path
node script/test-renderer.js ../search-panel/benchmark/live.test.js
node script/test-renderer.js ../search-panel/benchmark/preview.test.js
node script/test-renderer.js ../search-panel/benchmark/project.test.js
node script/test-renderer.js ../search-panel/benchmark/scale.test.js
node script/test-renderer.js ../search-panel/benchmark/scroll.test.js
```

| Record           | Workload                                                                                                      | What to compare                                                                                                                                               |
| ---------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SEARCH_LIVE`    | Extend and shorten a literal on 120, 1,500 and 30,000 lines. Repeat with a regex on the two larger documents. | Compare input to the correct visible width and count, marker creations, frame gaps, missed callbacks, empty counters, missing highlights and false negatives. |
| `SEARCH_PREVIEW` | Type 24 replacement drafts over 64 matches per line from a real project scan.                                 | Compare per-match expansions and uniform previews separately for literal and capture-dependent replacements. Check the final text, scroll position and width. |
| `SEARCH_PROJECT` | Update a large file repeatedly, then remove groups from an 8,000-file result.                                 | Compare group rebuilds, synchronous time and time through layout while the selected result and first visible row differ.                                      |
| `SEARCH_SCROLL`  | Scroll through varying match densities and reverse direction.                                                 | Compare layout time, inserted nodes, frame gaps and width after the full decorations return.                                                                  |

The live benchmark starts with an explicit search. Each of the next six edits changes the expected width on every row. The previous highlight may stay visible while a regex runs, so the timer waits for the new width and the current query's complete count. Compare the three new prefixes (`extendMs`) separately from the return to earlier queries (`backspaceMs`). The 30,000-line regex case runs at the top and again at row 24,000, beyond the initial result preview. Compare gaps against the idle cadence in that run. Frame intervals measure renderer callbacks. They do not measure display presentation.

`SEARCH_SWITCH` measures twelve tab changes or scroll steps including a reversal. It repeats with the panel visible and hidden, an empty query and two match densities. Compare search sessions, created markers and transitions still waiting for the correct viewport or complete count after one frame. Hidden Find has no visible highlight requirement.

`SEARCH_SCALE` builds synthetic project results in batches of 50 files with 100 matches per file. At 100,000 and 500,000 matches it refreshes an offscreen file, then jumps between the first and last results. Compare the synchronous projection read, complete layout, callback gaps, offset array replacements and mounted rows. This isolates the view from filesystem traversal.

For retained memory, use a separate isolated development window. Attach an empty project result pane with context disabled. Collect garbage with the Chrome DevTools Protocol command `HeapProfiler.collectGarbage` and record `Runtime.getHeapUsage().usedSize`. Add 100 hits on distinct lines per file, keeping the source result and its replacement callback. Measure again after revealing the last match at 1,000 and 5,000 files, then after clearing and closing the pane. Subtract the empty-pane reading and report the JavaScript heap separately from process memory. Keep forced collection out of frame timings.

Compare the first expression immediately after enabling regex mode and again after allowing time for worker preparation. With recent Core builds the visible regex field can prepare a worker before typing, and a complete offset index can serve deeper viewports. Repeat on the editor revision used by package CI to exercise the fallback. In both runs test a reversal beyond the first 2,000 hits and check the highlighted rows against the active document.

Use the same Core revision, package dependencies and viewport for paired runs. The optional uniform preview requires a Core build that exposes `previewUniformReplacement` on scan results. With older builds the package expands each match separately. Keep timing thresholds out of the functional suite.
