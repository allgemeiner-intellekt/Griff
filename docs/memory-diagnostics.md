# Local memory record

The main process appends memory samples to
`~/Library/Application Support/SuperCmd/diagnostics/memory.jsonl`, with one older
file, `memory.1.jsonl`. (The folder is Electron's `userData`.) The two together
stay within 4 MiB, roughly one to four weeks of samples depending on how many
processes are running. The record never leaves the machine and holds only numbers
and allowlisted identifiers (`src/shared/memory-diagnostics-views.ts`).

A sample is taken 30 s after launch, then every 10 minutes. Main checks growth
once a minute and adds a sample when a process grew by 256 MiB since its last
sample, at most one such sample per 5 minutes. A failed write is retried at the
next check. No heap snapshots are taken: they
contain clipboard text.

```sh
cd ~/Library/Application\ Support/SuperCmd/diagnostics
cat memory.1.jsonl memory.jsonl 2>/dev/null | jq -R -c 'def mib: if . == null then null else . / 1048576 | floor end;
  fromjson? | . as $s | .processes[] | select(.launcher or .type == "Browser")
  | [$s.at, $s.reason, $s.launcher.visible, $s.launcher.views, .type,
     (.physFootprintBytes | mib), (.residentBytes | mib)]
  + (if .launcher then $s.launcherHeap else $s.mainHeap end
     | [(.usedHeapBytes | mib), (.externalBytes | mib)])'
```

Columns: time, reason, launcher visible, views, process, footprint, RSS, used JS
heap, external memory (MiB; `null` when unavailable).

| Field | Meaning on macOS |
| --- | --- |
| `physFootprintBytes`, `peakPhysFootprintBytes` | Kernel `phys_footprint` from `proc_pid_rusage`, now and lifetime peak. Includes compressed and swapped pages. `null` if the native addon is unavailable |
| `residentBytes` | Electron `workingSetSize`, which is RSS. Excludes compressed and swapped pages, so it can fall while real usage grows. Electron's `privateBytes` is Windows-only |
| `mainHeap`, `launcherHeap` | V8 figures for that isolate in bytes; `blink*` covers Blink's own heap. Other isolates (workers) are not included |
| `launcher.views` | Mounted views, from the launcher document's own answer. Extensions hosted in the background are not views and are not listed |
| `launcher.missing` | Why the view or `launcherHeap` is `null`: `no-launcher` (no live renderer), `no-answer` (within 2 s), `process-changed` (died or replaced meanwhile), `invalid-answer`, `not-mounted` (loading, or the app unmounted) |
| `launcher.viewMountedWhileHidden` | A view other than the root list is still mounted in the hidden launcher. Views in their own window (`detached-*`) do not count |
| `pid` with `createdAt` | Identifies one process lifetime; a change means it was restarted |
| `samplingForSec` | Elapsed time since sampling started, on the same clock as the cadence |

A launcher that hangs cannot say what it has open; its process memory is still
recorded. Look at the last earlier sample with `launcher.views` set and the same
launcher `pid` and `createdAt`. While the hang lasts, each new file starts with a
copy of it, so it can appear twice. After a restart it ages out like any record:
copy both files.

Only Electron's own processes are listed. Native helpers and processes started by
extensions are not. Process names are not recorded.
