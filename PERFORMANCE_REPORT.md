# Performance report

Measured on 2026-12-20 on a release build from that day. The build in the installer also keeps agents from overwriting each other. It was measured again in part, see "The latest build" below. The sizes are those of the build in the installer. The computer: Intel Core i7-13620H, 32 GB, Windows 11 Pro, WebView2 159. Nothing else was being built or tested at the time.

## Against the targets

| | Target | Measured | |
|---|---|---|---|
| Installer | 10 to 30 MB | 2.9 MB | Smaller than the range |
| Installed | Under 80 MB | 7.5 MB | Met |
| Memory, idle | Under 150 MB | 76 MB | Met |
| Memory, active, without agents | Under 300 MB | 121 MB | Met, except for moments when terminals print without a pause |
| Start | Under 2 s | 0.47 s | Met |
| Processor, idle | Near zero | 0.6% of one core or less | Met |
| Canvas | Smooth | 7 ms a frame with 1,000 items | Met |

The program is small because Windows already has the browser engine that draws the window. That engine is part of Windows 11 and is not counted in the sizes. Its memory **is** counted.

## Start

Time from starting the program until the whole window is drawn.

| | Middle | Slowest | Starts |
|---|---|---|---|
| Usual start | 473 ms | 526 ms | 12 |
| First start ever, with an empty data folder | 585 ms | 658 ms | 3 |
| Workspace with several hundred items | 495 ms | 541 ms | 5 |

One first start on an earlier build took 1,046 ms.

The first start after Windows itself restarts was not measured. Expect it to be slower, because nothing is in the disk cache yet.

## The latest build

The computer was busier this time, so the build before it was measured in turns with the new one, 36 starts each.

| | Before | Latest build |
|---|---|---|
| Start, average of three middle values | 599 ms | 589 ms |
| Four agents answering at once, with a terminal open | 121 MB, 30% of one core | 122 MB, 39% |
| Idle | 76 MB, 0.4% | 0.5%. The memory was not comparable: it read 26 MB, because Windows had moved most of it out |
| Closed to the tray | 4.1 MB | 4.1 MB |

Only the starts were measured in turns. The other values in the column "Before" are the earlier ones from the next table. An agent that works alone costs no extra tokens. With Claude Code, each check before or after a tool takes about 0.06 seconds.

## Memory and processor

| Situation | Memory | Processor, share of one core |
|---|---|---|
| Idle | 75.8 MB | 0.4% |
| Idle, workspace with several hundred items | 81.7 MB | 0.6% |
| Four agents answering at once, with a terminal open | 121.2 MB | 30% |
| Four linked terminals with their notes open, idle | 110.4 MB | 0.6% |
| The same, while two of them print 60,000 lines each | 319 MB | 100% |
| The same, 8 seconds later | 178.6 MB | 1% |
| Closed to the tray | 4.1 MB | 0% |

These figures are private working set, which is what Task Manager shows as "Memory", for the app and all its browser processes. Memory shared with other programs is left out. Counting it too gives 349 MB idle and 400 MB active, but most of that is engine code that Windows holds once for every program that uses it.

Agents are separate programs and are **not** included. They can be much larger than the app: one OpenCode chat reserved about 900 MB here. An agent program ends after five idle minutes.

## Long session

This was measured on the build before linked terminals were added, and not again since. 15 minutes without a pause: 240 short and 21 long answers, 87 terminals and 261 items made. At the same time a group of two agents talked without stopping and gave 432 answers, none of them with an error.

| | After 6 s | After 5 min | After 15 min |
|---|---|---|---|
| Everything | 131 MB | 153 MB | 164 MB |
| The app's own process | 7 MB | 12 MB | 17 MB |

There were no script errors. Growth slowed down but had not fully stopped after 15 minutes. On an earlier build, 360 answers in three chats stayed level at about 16.5 MB. Sessions of many hours were not tested.

## Canvas

With 1,000 items, 42 near the screen are drawn. Frames while panning: middle 7.0 ms, 95% under 9.7 ms, slowest 15.8 ms. A 60 Hz screen allows 16.7 ms.

## Disk

| Kind | Size | Notes |
|---|---|---|
| Installer | 2,905,969 bytes | One file |
| Installed | 7,503,454 bytes | Two files: the program and its uninstaller |
| Portable program | 7,422,464 bytes | One file |
| App data, new | 8 MB | Nearly all is the browser engine's cache |
| App data after all the tests | 14 MB | Without the crash files described below |
| Your files | Yours | Plain files in your vault. Projects stay where they are |
| Source code | 1.8 MB | With tests and icons |
| Development packages | 113 MB | `node_modules`; delete it when you don't build |
| Rust build folder | 2.3 GB for a release | `src-tauri/target`; delete it when you don't build |
| Agents and models | Not ours | Switchyard never downloads them |

**Settings > Storage and vault** shows what each kind takes and can clear the parts that can be made again.

## What was improved

| Found | Before | After |
|---|---|---|
| Status lights that faded were redrawn at the screen's full rate | 58% of one core with four agents | 30 to 42%, depending on the run |
| Each notification kept three Windows handles in the library that sent it | 22 KB each, for good | None. The library is gone |
| Git's launcher on Windows takes four times as long as Git | 83 ms a call | 20 ms |
| A crash of the browser engine leaves a copy of its memory on disk, which can hold your text | 34 MB each, never removed | Removed at the next start |

## Measure it again

Run the app tests once, because they make the large workspace. Then:

```powershell
node tests/app/perf.mjs
```

```powershell
node tests/app/soak.mjs 15
```
