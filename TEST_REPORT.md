# Test report

Version 0.1.0, 2026-12-21, on Windows 11 Pro (build 26300), WebView2 159. The tests ran on the release build that is in the installer, except where a row says otherwise.

| | Result |
|---|---|
| App tests | 224 of 224 pass. In the first full run of this build, the test copy stopped answering in the middle of the workflow tests, and the tests after that failed with it. Run again, all of those groups passed. The local AI model on this PC was busy at that time; the cause was not proven |
| Tests with real OpenCode answers | Not run on this build. On earlier builds of the same day 6 of 6 passed, and later 3 passed before OpenCode's free usage limit was reached |
| Unit tests | 56 of 56 pass |
| Providers checked with real answers | OpenCode; Ollama on 2026-12-19; Codex and Locally Uncensored (an OpenAI-compatible server on this PC), used by the owner on 2026-12-21 |
| Real programs with a pretend model | Claude Code 2.1.317 and OpenCode 2.3.0 on one project with another agent, in chats and in terminals. They used separate settings |
| Real program with a real local model | OpenCode, started with `ollama launch opencode` in a terminal, on an 8B Qwen 3 model, next to a pretend agent. It was stopped twice, read the file, changed only its own line, and said correctly who the other agent was. This was one run, on a faster build of the same code |
| Real program with a pretend model, on an earlier build | OpenClaw 2026.11.12: connected, answered three times, and kept its session after a restart. This was before agents on one project were kept from overwriting each other |
| Providers checked without real answers | Claude Code (the real program with a pretend model, and a stand-in), Gemini CLI, Antigravity, any OpenAI-compatible server |
| Providers never started | Copilot CLI, Grok, Hermes, Junie, OpenRouter, LM Studio |

## How to run them

```powershell
npm run test:app
```

This starts the built app with its own data folder and drives the real window: mouse, keyboard and files. Your own workspace is not touched. Agents are played by small scripts in `tests/app/fake` that speak each program's own protocol, so the tests cost nothing and can produce errors on purpose.

Name suites to run only those, for example `node tests/app/run.mjs agents work`. `work` needs `agents` before it, because that one links the test project.

The suite `real` uses the real Claude Code, OpenCode and `ollama launch` if they are installed, with a pretend model and settings folders of their own. It skips a program that is missing.

Use `node tests/app/run.mjs --live --installer` to add real OpenCode answers, and to install, upgrade and uninstall. You need Git for Windows, and Edge for the phone tests.

## What was tested

The names are the suites in `tests/app`.

| Area you asked for | Result | What was checked | Suite |
|---|---|---|---|
| Startup and shutdown | Pass | First start, restart, closing the last window, closing to the tray and coming back from it | `life` |
| Projects | Pass | Link a folder, browse, edit, see changes, commit only the chosen files | `rest`, `work` |
| Canvas | Pass | Drag, resize, snap, groups, links, undo, and the same view after a restart | `ui`, `rest`, `life` |
| Several agents at once | Pass | Six started: four ran and two waited. Two live OpenCode chats answered side by side | `agents`, `live` |
| Several agents on one project | Pass | A whole file or someone's lines are not overwritten; changes in different places both stay; two agents make the same new file; the user changes a file in between, or while asked for permission; Git commands that throw work away are stopped; what a command overwrites is reported and put back; undo leaves the files of others alone; one agent alone hears nothing; an agent that reads in its own way is not refused for ever; agents in terminals; secrets are never kept; switched off; the record deleted | `together` |
| The same with real programs | Pass, with a pretend model | Claude Code and OpenCode, each in a chat and in a terminal, and OpenCode started by `ollama launch`, next to another agent. Each was stopped, was told why, read the file again, and both changes stayed; a small real model once did the same | `real` |
| Group chat | Pass | Taking turns for 20 rounds, `@name`, `@all`, handing over, joining and leaving in the middle, a permission for each agent, Stop, a failing member, a kill in the middle of a round. Two real OpenCode agents talked and stopped by themselves, on an earlier build | `group`, `crash`, `phone`, `live` |
| Real answers and streaming | Pass for OpenCode and Ollama | Text arrives in pieces; steps, tokens and cost are shown | `live`, `agents` |
| Cancelling | Pass | A long answer stopped in under half a second | `agents` |
| Terminal | Pass | PowerShell, Command Prompt and Bash; a flood of output stays bounded | `work`, `more` |
| Linked terminals | Pass | Opened by eight requests at once without starting twice; typing and pasting in one and in all; linking running terminals with what they showed; notes changed by two sides at once; output that arrives while a tab opens; changes of width and font size; ended ones stay ended; agents read only after a yes, only linked ones, and can't type | `linked` |
| Terminals on a canvas | Pass | Added from the canvas, typed in, Escape stays in the terminal, the mouse selects the right letters while zoomed out, the same terminal is there when the canvas opens again | `linked` |
| Agents that refuse the workspace tools | Pass | Works without them on a new and a resumed session, says so once, gets them when a newer version takes them, works in a group; other errors stay visible | `agents` |
| Provider failures | Pass | Not installed, crashed, usage limit, too many requests | `agents` |
| Network failures | Pass | Server not reachable, and a connection cut half way through an answer | `agents` |
| Files | Pass | A file changed elsewhere is never overwritten. Twelve items made at once with one name become twelve files | `work` |
| Search | Pass | Names, text, chats, tags and the trash | `work`, `rest` |
| Cards | Pass | Nine templates. A hostile card tried 16 ways out and all were refused | `ui` |
| Browser isolation | Pass | A web page can't reach the app, its files or its data, in a frame or in its own window | `ui` |
| Workflows | Pass | Sequence, decision, parallel, approval, retry, cancel; endless loops and token use are stopped | `work`, `more` |
| Schedules | Pass | Started within a tenth of a second of its time; runs from the tray; made and run from the form | `work`, `life`, `rest` |
| Plugins | Pass | Installed switched off, each permission checked, access ends when switched off | `work`, `more` |
| Phone access | Pass in a browser the size of a phone | Off by default, TLS, pairing with a yes on the computer, five wrong codes, limits, removal | `work`, `phone` |
| Separate copies | Pass | Two agents in their own copies don't touch each other; bring in only some files; a second copy for the same chat | `work`, `rest` |
| Restoring | Pass | Tabs, canvas place and card data return. After a kill, an unfinished answer comes back, marked as cut off. Crash files of the browser engine are removed | `life`, `crash` |
| Long session | Pass, on the build before linked terminals | See PERFORMANCE_REPORT.md | `soak` |
| Installer | Pass | Silent install, upgrade while running, uninstall. Your files stay | `installer` |

Every screen, all nine card templates, eight looks and the phone pages were also looked at in pictures.

## Faults the tests found, now fixed

- A chat could start by accident when Enter was pressed before the search had answered.
- Two items made at the same instant with one name shared one file.
- Commands with a space in their path were cut in the wrong place. This affected custom editors, arguments and speech programs.
- The custom editor setting described `{file}`, but only `{path}` worked.
- A phone key that did not match its certificate blocked phone access for good. Now it is made again.
- Every notification kept three Windows handles, so memory grew slowly in long sessions.
- The fading status lights used a large share of the processor time while agents worked.
- Crash files of the browser engine, which can hold your text, were never removed.
- A workflow or schedule that waited for a chat could receive the answer to another message in that chat.
- A chat could have its own copy of a project only once. The second time, the old branch was in the way.
- Removing a copy right after bringing changes in gave a false warning that work would be lost.
- A chat or terminal that came to the front could take the keys you typed in the search box. In a chat, Enter would then have sent them.
- A message such as “The terminals keep running” could cover an open menu and take its clicks.
- A terminal that had ended could show stray characters.
- Turning **Workspace tools** off, or changing a provider you added, did not reach an agent program that was already running.
- Linked terminals that were ended came back by themselves while their tab was open.
- A new font size did not reach the program in a terminal, so it went on drawing for the old width.
- Terminal output saved at one window width could come out garbled at another, in a tab opened again or in what an agent read. It was seen once and could not be repeated in 30 further runs of the old code, so the fix rests on unit tests of that situation.
- The message that linked terminals keep running stayed after they were opened again, and covered the button that closes their notes.

- Restoring several items from the trash one after the other: the message about the first covered the button of the next.
- OpenCode, started in a terminal of an app that was itself started from a shell, worked in the shell's folder and not in the project's.
- `ollama launch opencode` with a task that has spaces in it failed, because the folder of this Windows user has a space. Outside the app it still does.
- Agents such as Antigravity that get their message as an argument of a batch file failed when it had more than one line.
- An agent that wanted to make a file was refused when someone had deleted a file of that name before, though it had never known it.
- An agent that reads files with commands would have been refused again and again.
- A text file written by a PowerShell command counted as not being text, so lost lines in it were not noticed.
- A server whose address needs `/v1` only answered 404, with no hint of what to change. Found by the owner with Locally Uncensored.
- Codex was reported as not installed when it came only with the Codex desktop app.
- On a zoomed canvas, selecting text in a terminal with the mouse picked the wrong letters.

## Not verified

| What | Why |
|---|---|
| Claude Code with a real answer | Its settings on this PC hold what looks like a placeholder key, so the program refuses. It was not changed. The program itself ran with a pretend model |
| How well larger models react when they are stopped or hear about others | One small local model did well in one run. Otherwise a pretend model followed a script, and what it was given was checked word for word |
| Codex and Gemini CLI next to other agents | Codex is installed now but was not run next to another agent; Gemini CLI is not installed. Both were tested with stand-ins that speak their protocols |
| A real Codex chat in these tests | Left out, so that the tests don't use your Codex quota or add to its history. You used it yourself |
| Copilot, Gemini, Antigravity, Grok, Hermes, Junie | Not installed here |
| A group of different real providers | Only OpenCode gives real answers here. Mixed groups were tested with stand-ins |
| OpenClaw with a real model and your own settings | It ran with separate, temporary data and a pretend model |
| OmniRoute | It was not running. The steps come from its own documentation |
| OpenRouter, LM Studio | No key; not running |
| Real OpenCode answers on this build | The free usage limit was reached. Since the passing run, project copies changed, and linked terminals and the guard against overwriting were added |
| A real agent that reads linked terminals or uses their notes | Tested with a stand-in agent and a stand-in model server only |
| A real phone over Wi-Fi | Only a phone-sized browser on this PC was used |
| Windows voice typing (Win+H) | Needs a person speaking. A speech program of your own was tested with a pretend microphone |
| Windows pop-ups on the screen | The app sends them and a click opens the right chat, but nobody watched one appear |
| Windows 10, and the start after a reboot | Only Windows 11 was available, and the PC was not restarted |
