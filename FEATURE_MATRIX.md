# Feature matrix

73 features: 71 built, 2 left out. "Pending" means the code was tested against a stand-in, not the real service. The tests are in `tests/app`, and their results are in [TEST_REPORT.md](TEST_REPORT.md).

| ID | Feature | Expected behaviour | Approach | Status | Test | Known limits |
|---|---|---|---|---|---|---|
| W1 | Collapsible, resizable sidebar | Vault tree with folders first, search filter, context menus | React tree over the `tree` request | Done | `ui`, `life`; looked at |  |
| W2 | Tabs and split view | Open anything as a tab; second pane; reorder, close, reopen | Per-window tab state in app data | Done | `ui` tabs; `rest` side panel | The second pane is the side panel, which shows any item or the assistant |
| W3 | Multiple windows | Open a tab in its own window; same live sessions | Tauri windows; all state lives in Rust | Done | `ui` second window |  |
| W4 | Continue list and agent indicators | Running, waiting and finished chats at the sidebar foot | Derived from backend chat status | Done | `ui`, `more` |  |
| W5 | Drag and drop | Sidebar rows to canvas/chat/focus; files onto chats | HTML5 drag data plus Tauri file drop | Done | `rest` drag and drop |  |
| C1 | Infinite canvas: pan, zoom, wheel, trackpad | 15–250% zoom around pointer; space or middle drag | One CSS transform; pointer events | Done | `ui`; 1,000 items measured |  |
| C2 | Select, marquee, move, resize, z-order, duplicate | Shift-click, box select, group moves, bring to front | Geometry in canvas state | Done | `ui` |  |
| C3 | Alignment guides, snapping, auto layout | Guides on edges and middles; tidy into a grid | Edge/centre comparison while dragging | Done | `ui` snapping, tidy |  |
| C4 | Groups (frames) | Ctrl+G frame that moves its contents | JSON Canvas `group` nodes | Done | `rest` |  |
| C5 | Persistent, multiple canvases | `.canvas` files in the open JSON Canvas format | Debounced atomic save; same format | Done | `ui`, `life`, unit tests |  |
| C6 | Culling and lazy rendering | Only nearby cards mounted; simple tiles far out | Viewport test plus level of detail | Done | `ui`: 42 of 1,000 items drawn |  |
| C7 | Backgrounds, canvas-only mode, minimap, undo | Wallpaper, hidden chrome, map, 40-step undo | CSS layers; snapshot history | Done | `ui` undo; `rest` map, minimal mode, wallpaper | Undo lasts until the canvas is closed |
| A1 | Parallel independent agents | Each chat has its own AI, model, folder, permissions, history | One actor thread per active chat | Done | `agents`: at most four at once; live with OpenCode | Changes that more than one agent may have made are named after all of them |
| A2 | Streaming, Markdown, highlighting, tool activity | Word-by-word text; steps fold into one line | Block events; own renderer | Done | `agents`, `ui` |  |
| A3 | Stop, queue, concurrency limit, elapsed time | Stop always stops; messages queue; N at a time | Cancel plus process-tree kill; queue | Done | `agents`: stopped in under half a second |  |
| A4 | Session resume and restore | Chats continue after restart | Provider session IDs; JSONL transcripts | Done | `life`, `crash` | Depends on the provider keeping its session; if it is gone, the saved text is sent instead |
| A5 | Retry, edit, duplicate, branch | Regenerate, edit and resend, duplicate a chat | Transcript truncation; new session where needed | Done | `agents`, `more`, `rest` |  |
| A6 | Permission modes | Read only, ask first, edits only, full | Host answers real provider requests | Done | `agents` | Codex and Antigravity can't ask, so they run read only or with the access you choose |
| A7 | Undo a turn | Put back files a turn changed, with redo | Git tree snapshots before and after | Done | `agents` undo and redo | Needs Git installed. Very large or ignored files are left out, and so are files that others changed too |
| A8 | Group chat | Several agents in one chat; `@name`, `@all`, taking turns; add and remove at any time | One member chat for each agent around one shared transcript | Done | `group`, `crash`, `phone`, unit tests | No limit on rounds or tokens, as you chose; Stop ends it. Real answers were checked with OpenCode only |
| A9 | Agents on the same project | None overwrites another; each hears what the others do; earlier versions can be put back; also for agents in terminals | One record of reads and writes, checked before each write; small plugins for Claude Code and OpenCode | Done | `together`; `real` with the real Claude Code and OpenCode and a pretend model; once with OpenCode on a real local model | Codex, Gemini and others are stopped only where they ask, otherwise noticed afterwards. What a command changes can't be known beforehand |
| P1 | OpenCode | Chats on the installed CLI and its accounts | ACP over stdio (`opencode acp`) | Done | **Live**: real answers, two at once |  |
| P2 | Claude Code | Chats on the installed CLI and its sign-in | `stream-json` with host permission prompts | Done, live check pending | `agents` with a stand-in that speaks its protocol; `real` with the program itself and a pretend model | The Claude Code sign-in on the test PC has a placeholder key, so it refuses to answer |
| P3 | OpenAI Codex | Chats on the installed CLI | `codex exec --json` and resume; found on PATH or inside the Codex desktop app | Done | `agents` with a stand-in, and finding it inside the real Codex app; used by you with real answers | It can't ask for permission, so it runs read only or with the access you choose |
| P4 | GitHub Copilot CLI | Chats on the installed CLI | ACP (`copilot --acp`) | Done, live check pending | Same connection as OpenCode (ACP) | Not installed on the test PC |
| P5 | Gemini CLI | Chats on the installed CLI | ACP (`gemini --experimental-acp`) | Done, live check pending | `agents` with an ACP stand-in | Not installed on the test PC |
| P6 | Google Antigravity | Chats on the installed CLI; cannot ask for permission | Print mode (`agy -p`) | Done, live check pending | `agents` with a stand-in | Not installed on the test PC. Plain text only, no tool steps |
| P7 | Grok, Hermes Agent, Junie | Chats on the installed CLIs | ACP presets with editable command | Done, live check pending | Same connection as OpenCode (ACP) | Not installed. Their start commands come from public docs and can be edited |
| P8 | OpenRouter, Ollama, LM Studio, custom endpoints | OpenAI-compatible chat with tools | Streaming HTTP client with a small tool loop. An address without `/v1` still works when the server needs it | Ollama and Locally Uncensored done; others pending | Ollama **live**; Locally Uncensored used by you; `agents` against a local test server | OpenRouter needs a key. LM Studio was not running |
| P9 | Discovery, custom paths, env, base URLs, models | Detect installs; list models; per-provider settings | PATH search; provider model queries | Done | `agents`, `life` |  |
| P10 | Other agents you add | Any ACP program, OpenAI-style server or command; works also when the agent refuses outside tools | Second try without the workspace tools, and a note in the chat | Done | `agents`; OpenClaw itself with a pretend model | OpenClaw decides by its own settings what it may do |
| V1 | Vault as plain files | `.chat .md .canvas .html .focus .url` in a user folder | Same idea, own schema, Documents/Switchyard | Done | `work`, unit tests |  |
| V2 | Projects linked to folders | Work stays in the original folder | `.switchyard-folder.json` holds the path | Done | `rest` project |  |
| V3 | Trash and restore | Deleted items kept and restorable | Vault trash with bounded retention | Done | `work`, `rest` |  |
| V4 | Export, import, backup | Zip the workspace and bring it back | Windows' own `tar.exe` writes the zip | Done | `work` | Project folders are not part of a backup |
| V5 | Crash recovery and autosave | Nothing lost after a crash | Atomic writes; append-only transcripts | Done | `crash`, `life` | Up to two seconds of an answer can be lost |
| F1 | File explorer, create, rename, safe delete | Project files view, recycle-style delete | Rooted file commands; Recycle Bin | Done | `work`, `rest` |  |
| F2 | External editors and Explorer | VS Code, Cursor, Zed, custom command | Detect on PATH and launch | Done | `rest` with a stand-in editor | VS Code, Cursor and Zed buttons were not clicked |
| H1 | Chat extras: attachments, images, drag and drop | Files and pasted pictures attach to messages | Paths for CLIs; image blocks where supported | Done | `rest` | Pictures reach providers that accept them; others get the file's path |
| H2 | Model, provider, permission selectors | In the chat footer | Menus from provider capabilities | Done | `agents`, `ui` |  |
| H3 | File-change summaries, tokens, context, cost | Shown per turn where the provider reports them | Usage events; snapshot diff | Done | `agents` | Cost only where the provider reports it |
| M1 | Focus views: tiles, stage, strip, wall | Saved `.focus` views over live sessions | CSS grid layouts over shared chats | Done | `ui`, `more` |  |
| T1 | Real terminals | PowerShell, cmd, bash, custom; tabs; search; resize | ConPTY via portable-pty; xterm.js loaded lazily | Done | `work` in three shells, `more` |  |
| T2 | Open a chat as its CLI | Same folder and conversation in a terminal | Launch CLI with its resume flag | Done | `rest` with a stand-in | Not for Ollama, LM Studio or OpenRouter, which have no such program |
| T3 | Linked terminals | Side by side on one project; type in all; shared notes; agents read with permission | `.terms` file; notes file in the project; two read tools | Done | `linked`, `together` | Programs other than Claude Code and OpenCode can still overwrite each other |
| T4 | Terminals on a canvas | A full terminal as an item on a canvas, next to chats and notes | A `.terms` file with one terminal, drawn live on the canvas | Done | `linked`: typing, Escape, selecting with the mouse while zoomed out, opening the canvas again | After a restart it starts a new shell in the same folder; what ran before is not started again |
| B1 | Browser tabs, cards and split view | Address bar, back, forward, reload, viewport presets | System WebView frames with no IPC | Done | `ui` | A site that refuses to be framed opens in its own window |
| B2 | Screenshots, DevTools, open externally | Capture the page; open in the normal browser | WebView2 CapturePreview | Done | `rest` screenshot | DevTools covers the whole window; opening the normal browser was not clicked |
| B3 | Element picker | Pick on localhost; element and picture go to a chat | Frame script limited to local hosts | Done | `ui` | Local addresses only, by design |
| K1 | Sandboxed interactive cards | HTML mini-apps with saved data, live reload | `card://` protocol, opaque origin, CSP | Done | `ui`: hostile card; `rest` internet permission |  |
| K2 | Starter cards | Checklist, calculator, timer, chart, tracker, form, data | Small bundled HTML templates | Done | `ui`: all nine templates |  |
| K3 | Refreshable data, export, AI-made cards | Refresh button; agents write card files | Approved script per card; workspace tools | Done | `more`, `work` |  |
| N1 | Markdown notes | Edit, preview, tables, checklists, tags, links, images | Shared renderer; plain `.md` | Done | `ui`, `rest`, `more` |  |
| X1 | @ references | Files, folders, notes, chats, canvases, cards, web pages | Suggestions; resolved to text when sent | Done | `agents`, `more` |  |
| X2 | Skills and slash commands | Markdown skills, per chat and per project | Vault `Skills`, plus folders read in place | Done | `agents`, `more` |  |
| S1 | Workspace assistant | Creates items, launches and checks agents | One tool registry: MCP for CLIs, functions for HTTP | Done | `rest`, `more` | The test used a stand-in agent |
| L1 | Visual workflows | Agents, input, output, notes, cards, decision, approval, delay | Rust engine; `.flow` files | Done | `work`, `more` editor |  |
| L2 | Parallel runs, retry, limits, logs, templates | Bounded steps, time and tokens; cancel | Hard caps in the engine | Done | `work` |  |
| D1 | Scheduling | Later, recurring, retry time; history | One sleeping thread; app must be open | Done | `work`, `rest`, `life` | Runs only while the app is open or in the tray |
| R1 | Remote control from a phone | QR pairing, status, send, stop, approve | LAN HTTPS, hashed device tokens | Done, real phone pending | `work`, `phone` in a phone-sized browser | The phone shows one certificate warning. Same network only |
| G1 | Git status, diff, branches | Changed files, diffs, switch branch | The user's own `git` | Done | `work`, `rest` | No push or pull; use the terminal or an agent |
| G2 | Worktree isolation and review | Own copy per chat; bring changes in | `git worktree`; patch apply | Done | `work`, `rest` |  |
| XP | Plugin system | Local packages, manifest, permissions, settings | Sandboxed HTML with a brokered API | Done | `work`, `more` | No online catalogue; you install from a folder |
| Q1 | Sketch | Freehand, shapes, arrows, text, undo, export | SVG shapes in `.sketch` | Done | `more` |  |
| U1 | Themes, accent, wallpaper, scale, motion, skins | Light, dark, system and custom | CSS variables | Done | `more`, `rest`; eight looks checked by eye | English only. Right-to-left text works |
| Y1 | Voice typing | Dictate into a chat, edit, then send | Windows voice typing, or the user's own recogniser | Own command done; Windows voice typing pending | `rest` with a pretend microphone | Win+H could not be tested without a person speaking |
| Z1 | Command palette and search | Ctrl+K over everything, with restore | In-memory index; no search server | Done | `ui`, `work`, `rest` |  |
| I1 | Notifications and inbox | Finished, failed, needs you; history; preferences | Native toasts; bounded history | Done; Windows pop-ups not seen | `rest`, `work` | A click opens the item. Pop-ups are sent, but nobody watched them appear |
| J1 | Statistics and cockpit | Tokens, cost, time, activity by day | Local daily totals; no telemetry | Done | `rest` |  |
| O1 | Settings, shortcuts | Organised pages; remappable keys | One JSON settings file | Done | `more`, `rest` |  |
| O2 | Keep running in tray, start at login | Agents keep working with the window closed | Tauri tray; Run registry key | Done | `life`, `rest`, `installer` |  |
| O3 | App updates | Tells you about new versions | Manual; no release server exists | Left out | None | There is no release server. Install a newer version over the old one |
| Y2 | Community leaderboard | Opt-in ranking | Left out: needs a hosted service | Left out | None | It needs a hosted service. The brief allows it only as a separate opt-in one |
