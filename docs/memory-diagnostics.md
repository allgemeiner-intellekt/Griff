# Local memory record

The main process appends memory samples to
`~/Library/Application Support/SuperCmd/diagnostics/memory.jsonl`, with one older
file, `memory.1.jsonl`. (The folder is Electron's `userData`.) The two together
stay within 4 MiB, roughly one to four weeks of samples depending on how many
processes are running. The record never leaves the machine and holds only numbers
and allowlisted identifiers (`src/shared/memory-diagnostics-views.ts`).

A sample is taken 30 s after launch, then every 10 minutes. Main checks growth
once a minute and adds a sample when a process grew by 256 MiB since its last
sample, at most one such sample per 5 minutes. No heap snapshots are taken: they
contain clipboard text.

```sh
cd ~/Library/Application\ Support/SuperCmd/diagnostics
cat memory.1.jsonl memory.jsonl 2>/dev/null | jq -R -c 'fromjson? | [.at, .reason,
  .launcher.visible, .launcher.views,
  (.processes[] | select(.launcher) | .physFootprintBytes / 1048576 | floor),
  (.processes[] | select(.type == "Browser") | .physFootprintBytes / 1048576 | floor),
  .launcherHeap.usedHeapBytes, .launcherHeap.externalBytes]'
```

| Field | Meaning on macOS |
| --- | --- |
| `physFootprintBytes`, `peakPhysFootprintBytes` | Kernel `phys_footprint` from `proc_pid_rusage`, now and lifetime peak. Includes compressed and swapped pages. `null` if the native addon is unavailable |
| `residentBytes` | Electron `workingSetSize`, which is RSS. Excludes compressed and swapped pages, so it can fall while real usage grows. Electron's `privateBytes` is Windows-only |
| `mainHeap`, `launcherHeap` | V8 figures for that isolate in bytes; `blink*` covers Blink's own heap. Other isolates (workers) are not included. `null` if the renderer did not answer within 2 s |
| `launcher.views` | Mounted views; `null` while unknown (loading, crashed, or the app unmounted). Extensions hosted in the background are not views and are not listed |
| `launcher.viewMountedWhileHidden` | A view other than the root list is still mounted in the hidden launcher. Views in their own window (`detached-*`) do not count |
| `pid` with `createdAt` | Identifies one process lifetime; a change means it was restarted |
| `samplingForSec` | Elapsed time since sampling started, on the same clock as the cadence |

Only Electron's own processes are listed. Native helpers and processes started by
extensions are not. Process names are not recorded.
