# Switchyard

A light, local workspace for AI coding agents on Windows 10 and 11. Put chats, notes, terminals, web pages, small apps and workflows on an endless canvas, and let several agents work at once.

It has no account, no telemetry and no server of its own. Your items are plain files in a folder you choose. "Switchyard" is a working name and has not been checked as a trademark.

## Install

Run `Switchyard_0.1.0_x64-setup.exe`. The programs are not stored with the source: take them from the Releases page of this repository if they are there, or [build them](#build). The installer works for your Windows user only and needs no administrator rights. Windows 11 already has the WebView2 runtime that draws the window; on an older Windows 10 the installer gets it from Microsoft.

The installer is not signed, so Windows may warn you the first time. To update, run a newer installer over the old version. Uninstall it from Windows Settings; your vault folder always stays.

**Portable:** `Switchyard-portable.exe` runs without installing. Set `SWITCHYARD_DATA` to a folder to keep all data there. It may not show Windows pop-ups, because Windows expects them from installed programs. The inbox in the app still has every message.

## Connect an agent

Install and sign in to the agent's own program first. Switchyard finds it and uses that sign-in.

| Provider | Needs |
|---|---|
| OpenCode, Claude Code, Codex, Copilot CLI, Gemini CLI, Antigravity, Grok, Hermes, Junie | Its command on this computer. Codex is also found inside the Codex desktop app |
| Ollama, LM Studio | The program running, with a model you downloaded |
| OpenRouter | An API key, kept in Windows Credential Manager |
| Your own | A command that speaks the Agent Client Protocol, or an OpenAI-compatible address, which usually ends in `/v1` |

Add or change them in **Settings > AI providers**. For an agent that is not in the list, choose **Add a provider**. Two examples:

| Program | Kind | What to enter |
|---|---|---|
| OpenClaw | Agent program that speaks ACP | Program `openclaw`, arguments `acp`. Start its Gateway first |
| OmniRoute | Server with an OpenAI-style API | `http://localhost:20128/v1`, and the key from its dashboard |

Some agents, such as OpenClaw, take no tools from other programs. Switchyard then connects without its workspace tools and says so in the chat. OpenClaw decides by its own settings what it may do on this computer, so the permission you choose in the chat covers only what it asks about.

TEST_REPORT.md says which ones were tested with real answers.

## Use it

| To | Do |
|---|---|
| Find or do anything | `Ctrl+K`; type `>` for commands only |
| Start a chat, note or terminal | `Ctrl+N`, `Ctrl+Alt+N`, `` Ctrl+` `` |
| Let several agents talk in one chat | **New > Group chat**, or **Add an agent** in a chat's menu |
| Work in several terminals on one project | **New > Linked terminals**, or **Link with** in a terminal's menu |
| Put a terminal on a canvas | **Terminal** in the canvas toolbar, or right-click the canvas |
| Go to the chat that needs you | `Ctrl+J` |
| Give an agent context | `@` for items, files and pages; `/` for a skill |
| Move around a canvas | Scroll to pan, `Ctrl`+scroll to zoom, double-click to write |
| See a few items together | Select them on a canvas, then **Focus** |
| Undo what an agent changed | **Undo** under its answer |
| See who works on a project, and put back what was overwritten | Open the project > **Agents** |
| Keep agents fully apart | Chat menu > **Own copy of the project** |
| Run something on a schedule | The clock, or a Schedule step in a workflow |
| Use it from a phone on your Wi-Fi | **Settings > Phone access** |

### Group chat

Choose who joins. You can add and remove agents at any time, and each one keeps its own model, permission and instructions.

| You write | Who answers |
|---|---|
| A message without a name | They take turns, round after round, until nobody has anything to add |
| `@name` | Only that agent, and whoever it hands the turn to with `@name` |
| `@all` | Everyone, once |

Each agent sees what you and the others said, with names. **A group has no limit on rounds or tokens**, so agents can keep talking, and using your plan or credit, until you press **Stop**. The row under the title shows the tokens used so far.

### Several agents on one project

Give each agent its own part of the work. Use chats, or start Claude Code or OpenCode in a terminal of this app, for example with `ollama launch opencode`. There is nothing to set up.

| What happens | How |
|---|---|
| Nobody overwrites anyone | A change is stopped when the file changed after the agent read it, or when it would undo lines of an agent that is still working. The agent is told why, reads the file again and carries on. Changes in different places of one file both stay |
| They hear about each other | At the start of a turn and after each step, an agent hears who else is here, what for, and what they changed. It can also ask for the exact lines |
| You see all of it | Open the project and choose **Agents**, or click **1 other here** in a chat. Linked terminals have an **Agents** button too |
| Nothing is lost | The version before each change is kept for up to 14 days, within 100 MB. **Put back the version before this** brings it back |

To add OpenCode with a local model, open a terminal on the project and run this with a model you have:

```powershell
ollama launch opencode --model <model>
```

Not every program lets itself be stopped beforehand:

| Program | Stopped before it overwrites | Hears about others |
|---|---|---|
| Claude Code 2.1.280 or later, OpenCode | Yes, in chats and terminals | Yes |
| Ollama, LM Studio, OpenRouter, your own server | Yes, in chats | Yes |
| Other agents, in chats | Only where they ask for permission. Otherwise you get a warning afterwards and can put the old version back | At the start of each turn |
| Other programs in terminals, and editors | No. What they change is noticed, and agents are told | No |

A command that an agent runs can change any file, and nobody can tell beforehand. Git commands that would throw away the work of others are stopped. For the rest the old version is kept. Files over 2 MB and files that may hold secrets are followed, but their contents are not kept.

You can switch all this off in **Settings > Agents and workflows**.

### Linked terminals

A set of terminals that work in the same project folder, side by side. Make a new one, or link terminals that already run: what they showed stays.

| Button | What it does |
|---|---|
| **Type in all** | What you type in one terminal goes to all of them. It is off each time you open the set |
| **Notes** | Opens `terminal-notes.md` in the project folder. You, and agents that work there, can read and change it. **Copy a message for agents** gives you a line to paste, so that they use it |
| **Agents** | Shows which agents work in this folder and what they changed |
| **Let agents read** | Agents in your chats can read what these terminals show without asking. Until you turn it on, a chat asks you first, unless you gave it full access |

Agents can never type in your terminals. Terminals can show passwords and keys, so turn on **Let agents read** only where that is fine.

Closing the tab leaves the terminals running; **End all of them** is in the menu. After the app restarts, a set opens with new terminals. It never runs a command by itself. Claude Code and OpenCode don't overwrite each other here (see above). Other programs still can, so give each of those its own files.

### Cards

Cards are HTML files that run in a sandbox. They keep data with `card.get()`, `card.set(data)` and `card.onData(fn)`. Ask an agent to make one, or start from a template. A sample plugin is in `examples/plugins/pulse`.

## Build

You need Node.js 20 or later, Rust 1.85 or later, and the Visual Studio C++ build tools with a Windows SDK.

```powershell
npm install
```

```powershell
npm run tauri dev
```

```powershell
npm run tauri build
```

The installer is written to `src-tauri/target/release/bundle/nsis`, and the portable program is `src-tauri/target/release/switchyard.exe`.

Run the unit tests, then the tests that drive the built app (they use a data folder of their own):

```powershell
cargo test --manifest-path src-tauri/Cargo.toml
```

```powershell
npm run test:app
```

### Options for developers

| Variable | Effect |
|---|---|
| `SWITCHYARD_DATA` | Keeps settings and the default vault in this folder, apart from the normal ones |
| `SWITCHYARD_QUIET` | For automated tests: windows don't take the keyboard, and phone access listens on this computer only |

## More

- [ARCHITECTURE.md](ARCHITECTURE.md): how it is built, and the security rules
- [FEATURE_MATRIX.md](FEATURE_MATRIX.md): every feature, its state and its limits
- [TEST_REPORT.md](TEST_REPORT.md) and [PERFORMANCE_REPORT.md](PERFORMANCE_REPORT.md)
- [DEPENDENCIES.md](DEPENDENCIES.md): what it is built with, and why
- [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt): the licenses of the libraries inside the program

## License

MIT, see [LICENSE](LICENSE). The libraries inside the program keep their own licenses, listed in [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt).
