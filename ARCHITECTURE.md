# Architecture

Switchyard is one Windows program. It has a Rust process for everything privileged and a window drawn by the WebView2 that Windows already has. There is no server, no bundled browser and no background service.

```
 window (React, system WebView2)          Rust process                      outside
 ────────────────────────────────         ───────────────────────           ─────────────────────
 canvas, chats, notes, settings  ──rpc──▶ main.rs  one command, checked ──▶ vault folder (your files)
                                 ◀─events─ store.rs settings, events        project folders (in place)
 cards, plugins  (sandboxed frames)       agents.rs, drivers.rs ─────────▶ agent CLIs, local model servers
 web pages       (frames or windows)      tools.rs  workspace tools ◀─────── agents, over 127.0.0.1
                                          flow.rs, sched.rs                 
                                          git.rs, term.rs ────────────────▶ Git, shells
                                          remote.rs ──────────────────────▶ paired phones (off by default)
```

## Where things live

| Part | Files |
|---|---|
| The only command the window can call, window and tray life cycle | `src-tauri/src/main.rs` |
| Settings, safe file writes, events, secrets, log | `store.rs` |
| Items, search, trash, backup, renames, folder watch | `vault.rs` |
| Chats: queue, turns, permissions, undo, recovery | `agents.rs` |
| Group chats: members, whose turn it is, what each one has read | `group.rs` |
| One driver for each way of talking to an agent | `drivers.rs` |
| Agents on the same project: who changed what, no overwriting, earlier versions | `together.rs` |
| The plugins through which Claude Code and OpenCode take part | `hooks.rs`, `assets/opencode.js` |
| Tools that agents may use on the workspace | `tools.rs` |
| Workflows, schedules | `flow.rs`, `sched.rs` |
| Undo points, isolated copies, commits | `git.rs` |
| Terminals | `term.rs` |
| Sets of linked terminals, their notes, what agents may read | `linked.rs` |
| Cards, plugins, web pages, windows, notifications | `web.rs` |
| Phone access | `remote.rs`, `assets/remote.html` |
| Interface | `src/`: `store.ts` (state), `app.tsx` (frame), one file for each kind of item |
| Tests of the running app, with stand-in agents | `tests/app` |

## Storage

Items are ordinary files in the vault, so any other program can read them.

| Item | File |
|---|---|
| Note | `.md` |
| Canvas | `.canvas`, in the open JSON Canvas format |
| Card | `.html`; the data it keeps is in `.switchyard/card-data/` |
| Chat | `.chat` holds its settings; messages are in `.switchyard/chats/` |
| Workflow, sketch, focus view, web link | `.flow`, `.sketch`, `.focus`, `.url` |
| Linked terminals | `.terms`: names, shells and the folder, never a command |

Settings, layout, inbox, statistics and run history are small JSON files in `%APPDATA%\dev.switchyard.app`. SQLite was left out: nothing here needs queries that a scan of plain files can't answer in time (see PERFORMANCE_REPORT.md).

Every write goes to a temporary file first and then replaces the old one. A save is refused if the file changed since it was read. A damaged settings file is copied aside, not overwritten. Projects stay in their own folders and are never copied, except when a chat is given its own Git worktree.

## Agents

A chat is a queue of prompts. One turn runs at a time in a chat, and at most four across the app (a setting). A driver turns the provider's own protocol into the same events: text, thinking, tool use, questions, usage.

| Way of talking | Providers |
|---|---|
| Agent Client Protocol over stdin/stdout | OpenCode, Copilot CLI, Gemini CLI, Grok, Hermes, Junie, your own |
| Claude Code's `stream-json` | Claude Code |
| `codex exec --json` | Codex |
| Plain output of one command | Antigravity |
| OpenAI-compatible HTTP, with the app's own small tool loop | Ollama, LM Studio, OpenRouter, your own server |

- Agent programs start when a chat needs them and end after five idle minutes. A session is resumed by its id.
- An agent that refuses the workspace tools is asked for a session again without them, also when it resumes one. The chat says so once. They are offered again at the next start. Any other error is shown as it is.
- The app never signs in for you. Each program uses its own sign-in, and API keys are in Windows Credential Manager.
- A program is looked for on PATH. Codex is also looked for inside the Codex desktop app, through the Windows package API.
- For a server address without a path, the app asks `/models` and then `/v1/models`, and keeps using the one that answers.
- An unfinished answer is saved every two seconds. After a crash it comes back with a note that it was cut off.
- Child processes belong to a Windows job object, so they end with the app, even after a crash.
- OpenCode gets its own state folder, because its background server is otherwise shared with the user's own OpenCode window.

### Agents on the same project

`together.rs` keeps one record for all chats and terminals: what each agent read, what it wrote, and the contents before and after. Agents belong together when their folders are in the same Git repository, or are the same folder.

| Step | What happens |
|---|---|
| Before a write | The file is compared with what this agent last read. If someone changed it since, replacing all of it is refused. Replacing a piece that is still there word for word is fine. A change that takes out lines of an agent that is still working is refused too. Two agents can't write one file at the same moment |
| While the user is asked | The file is free for others. After the yes it is compared again |
| After a write | The change is recorded. If it took out most of what someone wrote, both are told, and the user gets a message |
| After a command | Known files are compared, because a command can change anything. If two agents could have done it, the record names both |
| At the start of a turn, and after each step | The agent gets what is new: who started or finished, and the changed lines. An agent that is alone gets nothing, so this costs no tokens |

How each program takes part:

- **The app's own tool loop** (Ollama and other servers) asks before each write.
- **Claude Code** runs this program with `--hook` before and after each tool. That takes about 0.06 seconds. In chats, versions before 2.1.280 are guarded only where they ask for permission.
- **OpenCode** loads a small plugin that talks to the app directly.
- **Other ACP agents** are guarded where they ask for permission. When one can't be told why it was refused, it gets the reason as its next message, at most three times in a turn.
- An agent that was refused must read the new version first. A command that names the file counts as reading it. A program that never says what it reads is let through once it has been told, because it could not prove that it looked.
- **Codex and programs that can't ask** are followed: what they report and what changed on disk is recorded afterwards.

Both plugins are in the app's data folder. Terminals and chats point to them with environment variables, so the user's own settings for these programs are not changed. A terminal gets a key of its own that opens only this part and ends with the terminal. OpenCode windows normally share one background server, which could not tell terminals apart. So `opencode` in a terminal of this app starts with `--standalone`, through a small batch file that comes first in that terminal's `PATH`. It is named there by its short Windows path, because `ollama launch` can't pass text with spaces to a batch file in a folder with a space.

**Undo** under an answer puts back only the files that this agent alone changed. Earlier versions are in `together/` in the app's data, for 14 days and up to 100 MB. **Settings > Storage and vault** deletes them.

### Group chats

A group is a chat file with a list of members. Each member is a chat of its own inside it, with its own program, session, model, permission and instructions. The group keeps one shared conversation, and remembers how far each member has read. On its turn a member gets only what is new, with a name on every message.

- Without a name, members take turns in their order until each one passes in a row. `@name` gives the turn to one member, and `@all` asks everyone once.
- For `@all`, members that read only or ask first work at the same time. Members that may edit without asking go one after another, so that **Undo** can tell their changes apart.
- A message you write in the middle is read on the next turn. **Stop** ends every member and the waiting turns.
- A member that fails is not asked again until you write.
- Text from a member can't pass itself off as a message from you or from another member.
- The app doesn't limit rounds or tokens in a group. This was a decision of the app's owner. The places for agents that work at the same time are shared with all other chats.

### Linked terminals

A set is a `.terms` file that names its terminals. The terminals themselves live in the Rust process, marked with the set they belong to, so every window shows the same ones.

- Opening a set starts each terminal once. One that ended stays ended until you start it again.
- Saved output is kept together with the window size it was drawn for. It is shown again, and read by agents, at those sizes in the same order, because Windows redraws only what changed and places it for the size of that moment.
- What you type goes to the others key by key, in order. What a terminal answers by itself, such as its cursor position, stays with its own program.
- The shared notes are a file in the project. While the panel is open it looks for changes every 1.5 seconds. Changes in different places are joined; for the same words you choose.
- Agents get two tools, to list linked terminals and to read one. Reading asks the user, also in a read-only chat, unless the chat has full access or the set is open to agents. That permission is kept in the app's data, not in the file, where an agent could write it. Terminals that are not linked can't be listed or read. There is no tool for typing.
- A terminal on a canvas is a set with one terminal, drawn live inside the canvas. On a zoomed canvas the terminal is drawn smaller or larger than its own size, so the mouse position is scaled back before the terminal reads it. Escape stays with the program in it.

### Limits against runaway work

An agent that was started by an agent or a workflow can't start more, and neither can a member of a group. An agent outside a group can read it but not write in it. At most six such agents work at once. Workflows have limits on steps, visits to a step, minutes, tokens and parallel steps, and they are read again before every step.

## Security

| Boundary | Rule |
|---|---|
| Window to Rust | One command. Rust checks that the caller is the app's own page, not a frame, and paths can't leave the vault or a linked project. |
| Cards and plugins | Frames with no origin, a strict content policy and no network. They can only send messages, and each request is checked. Internet access is a separate question for each card and ends when its code changes. |
| Web pages | Frames, or windows that have no access to the command. The element picker works on local addresses only and never reads typed text. |
| Agents | Four modes: read only, ask first, edits, full. Workspace tools use a port on `127.0.0.1` with a token for each chat, and follow the chat's mode. |
| Terminals | Agents read only linked ones, after a yes, and can't type. A phone can't open them, but it can answer an agent's question to read one, like any other question in a chat. |
| Plugins for Claude Code and OpenCode | They can only report to this part of the app and show who changed what. Their key works on `127.0.0.1` only and ends with the terminal |
| Files that hold secrets | `.env`, keys and credential files are not read or attached automatically, and no earlier versions of them are kept. The log removes text that looks like a key. |
| Phone | Off by default. TLS with a certificate made on this computer, a one-time code, and your approval on the computer. Only a hash of a phone's key is kept, and it can be revoked. A phone can chat, answer questions and write notes, but not write to a chat or group where an agent has full access. It gets no shell, files or settings. |

## Choices worth knowing

| Choice | Instead of | Why |
|---|---|---|
| Plain DOM and CSS transforms for the canvas | A canvas or graph library | Only items near the screen exist, so 1,000 items stay smooth, and text stays selectable |
| React and one small store | A state library | The state is small |
| `@xterm/xterm`, loaded with the first terminal | Writing one | A correct terminal is too much to write well |
| Windows voice typing by default | A bundled speech model | Nothing to download. A command of your own can be used instead |
| A self-signed certificate for phones | A cloud relay | No third party, at the cost of one browser warning per phone |
| No automatic updater | An update server | There is no server to trust yet |
