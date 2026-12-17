# Pixel Base

**A living pixel-art office and interactive task whiteboard for your AI agents.** Pixel Base is an [Orca](https://github.com/stablyai/orca) plugin originally created by [chantawatthanyaphattharin/pixel-base](https://github.com/chantawatthanyaphattharin/pixel-base) and extended in this repository (`kaio3o/pixel-base`) with a full-screen sticky-note whiteboard, worktree/session dispatch, Markdown task details, and persistent error logs.

![The Pixel Base office](docs/office.png)

*Demo mode (simulated agents and simulated usage numbers). Inside Orca the characters and the numbers are your real ones.*

## What you get

- **An isometric office** with five rooms (Dev Room, Meeting, Server, Lounge, Pantry), zoom, pan and fit-to-view.
- **Your real agents.** Every agent Orca reports, from every workspace (bot homes such as a bot's folder included), is a character named after its workspace.
- **Status you can read at a glance** (see the table below).
- **Three foldable docks** around the office: **Agents** (every agent with its kind, state and task, plus your workspaces; click one to show it), **Usage** (your plan limits — percent used and time to reset for the 5-hour and weekly windows, as Orca's own Usage panel shows them — and tokens used today and over the last 7 days per agent kind) and **Activity** (the state changes Orca reported). In a narrow sidebar they start folded to a one-line header that still shows a count.
- **A "needs you" chip** in the title bar: how many agents are waiting for you or blocked, longest first. Click it for the list; each row has a **Focus** button that shows that agent's terminal.
- **A warning when a plan limit is nearly used up:** the Usage chip turns amber from 70% of a window and red from 90%, and the dock says how long until it resets.
- **A profile card** when you click a character: Orca's own state and how long it has lasted, the task, the agent's last five finished runs, a choice of 14 looks (suit, hoodie, lab coat, sweater, safety vest; the look is only a costume, it says nothing about the agent), and two buttons: **Focus terminal** and **Open workspace**.
- **Interactive Meeting-Room Whiteboard & Sticky-Note Dispatch:** Click the whiteboard on the Meeting room wall (or the toolbar **白板** button) to open a full-screen 5-column whiteboard (`backlog`, `ready`, `working`, `review`, `done`). Supports single/JSON batch sticky-note creation, Markdown task details, dependency locking, `targetFiles` conflict warnings, project/worktree selection, existing chat session continuation via title combobox, context menu actions, and persistent terminal/dispatch logs. When returning to the office, the assigned character walks to the whiteboard, picks up the sticky note with a 💡 bubble, returns to its desk, and dispatches the task.
- **Interactive Office Editor & Dynamic Layout:** Edit furniture placement and desks directly in the office, with automatic `NavGrid` rebuilds, BFS connectivity checks, and custom furniture catalog import/validation.
- **Dynamic Window Weather & Ambient Lighting:** Real-time window weather effects, pixel rain, and an ambient lighting layer.
- **No external AI calls or telemetry.** Pixel Base only talks to your local Orca host and local Orca CLI.

## What's new in v0.4.1

- **Interactive office editor:** Place, move, and remove furniture interactively with automatic `NavGrid` rebuild and BFS pathfinding connectivity checks.
- **Dynamic `OfficeLayout` & custom furniture catalog:** Office rendering, solid obstacles, and desks are driven dynamically by `OfficeLayout`, with support for importing and validating custom furniture catalogs.
- **Dynamic window weather & ambient lighting:** Added dynamic window weather, pixel rain animations, and ambient lighting.

![Profile card](docs/profile-card.png)

*Selecting a character, or its row in Agents, shows its profile. The Focus terminal and Open workspace buttons appear for real agents only.*

## Requirements

- Orca **1.4.259 or newer** (the Windows build 1.4.277 was used for testing).

## Install

```sh
orca plugin install kaio3o/pixel-base
```

Orca lists exactly what the plugin is allowed to do and asks you to approve it with a fingerprint before anything runs. Read the next section first.

> This repository is a derivative of [chantawatthanyaphattharin/pixel-base](https://github.com/chantawatthanyaphattharin/pixel-base) under the MIT License. Because Orca derives the plugin publisher id from the GitHub repository owner, this version installs as `kaio3o.pixel-base`. Do not keep both `chantawatthanyaphattharin.pixel-base` and `kaio3o.pixel-base` enabled at the same time if you only want one Pixel Base panel.

### Upgrading from 0.2.0 or earlier

The GitHub account that publishes Pixel Base was renamed from `chantawat741` to `chantawatthanyaphattharin`, and the repository from `isometric-pixel-art` to `pixel-base`. Orca builds a plugin's id from the repository owner, so the plugin id changed with it:

| Versions | Plugin id |
| --- | --- |
| 0.1.0 to 0.2.0 | `chantawat741.pixel-base` |
| 0.2.1 and newer | `chantawatthanyaphattharin.pixel-base` |

If you installed 0.2.0 or earlier, Orca may not offer 0.2.1 as an update to it, because for Orca it is a different plugin. To move to the new one, install it and remove the old one:

```sh
orca plugin install chantawatthanyaphattharin/pixel-base
orca plugin uninstall chantawat741.pixel-base
```

Both are the same code and the same repository. Do not keep both installed: each adds its own Pixel Base panel. (Whether Orca will move old installs to the new id by itself has not been confirmed; this note will be updated when it is.)

## Permissions, and why

Pixel Base runs a small worker so it can focus terminals, which Orca only lets a worker do. Orca describes this level of access as running "in a separate Node.js process on the Orca host, with your user account's access to that machine", so you should know exactly what this plugin does with it.

| Capability | Why Pixel Base needs it | What it actually does |
| --- | --- | --- |
| `workspace:read` | Know which workspaces exist | Reads workspace names and branch names. |
| `agent:read` | Show your agents | Reads each agent's state, kind, title, task and terminal id, and listens for status changes. |
| `workspace:write` | The buttons on the profile card and the workspace list | Calls `terminal.focus` (show an agent's terminal) and `workspace.open` (show a workspace). |
| `workspace:create` | Creating a dedicated worktree when a whiteboard card enters `ready` | Fallback to `workspace.create` when creating a worktree for a whiteboard task. |
| `agent:launch` | Dispatching a whiteboard task when a character returns to its desk | Fallback to `agent.launch` when starting an agent for a whiteboard task. |
| `history:read` | The Usage dock | Calls `agent.listSessions` and adds up each session's token count. Orca's answer also contains each session's title, which is often the start of your first message; the worker throws titles, workspaces and branches away and sends the panel only totals per agent kind. |
| `storage:own` | Keep run counts and whiteboard cards across a restart | Writes `state.v1` (run counts/times) and `board.v1` (your local whiteboard cards) to the plugin's own private storage. Nothing leaves your computer. |

The plugin also listens to two things Orca offers a worker without a capability of its own: the `agent.tool.after` hook (every finished tool call of an agent running in an Orca terminal; observe only) and the `agent.status.changed` event. They feed the message above a character's head (next section). The worker keeps only counts from them and never stores, logs or sends a path, a command or any output. The panel listens for `workspace.created` to add one whiteboard card per reported workspace/task ID and animate its character; `agent.status.changed` and `workspace.changed` refresh progress from Orca's reported agent list.

**Orca CLI commands used by the worker:** the worker invokes Orca's own local `orca` CLI (fixed arguments, no shell, bounded timeouts) for `orca account list --json` (plan limits; emails stripped), `orca project list --json`, `orca agent installed --json`, `orca agent models --agent <id> --json`, `orca agent list --json`, `orca worktree create/remove --json`, `orca agent launch --json`, and `orca agent send --json` when you dispatch or manage whiteboard tasks. Nothing is sent anywhere outside your local Orca host.

## What the characters show

| You see | Orca reported | Notes |
| --- | --- | --- |
| Sitting at a desk, typing | `working` | |
| `?` bubble, worried face | `waiting` | The agent is waiting for you. |
| `!` bubble, angry face | `blocked` | |
| Light bulb, sparkles | `done` | Shown for a few seconds. |
| Music note, jumping, confetti | `done` with a clean outcome | Illustrative, shown right after the light bulb. |
| Crying | `done` with outcome `failure` | |
| Standing in the lounge, pantry or server room | idle (`done` for a while) | Idle agents leave their desk. |
| Sprout bubble | an agent the panel has just started showing | For its first few seconds (every agent gets one when the panel opens). |

Only working, waiting, blocked and done come from Orca. The light bulb, celebration, crying and idle poses are derived from `done` and are for fun, not extra facts. Pixel Base never invents an agent: the office is empty when Orca reports none.

## The message above a character's head

When an agent finishes a run, a small card appears above its character (above the icon bubble, which is unchanged):

| Card | When | Stays |
| --- | --- | --- |
| **Done.** 14 files, ✓ tests pass | the run changed files, and a test run ended with a pass | 90 s |
| **Done.** 3 files, ✗ tests fail | files changed and the last test run failed | 90 s |
| **Done.** 5 files | files changed, no recognised test run | 90 s |
| **Failed.** 2 files | Orca reported the run as failed | 90 s |
| Done · read 6 files · 21s (quiet grey card) | no files changed: a question, or only reading | 20 s |
| nothing | cancelled or interrupted runs, replies under 3 s | |

What it counts, and what it does not:

- A **file** is a distinct file the run wrote or edited: through Claude Code's Write, Edit, MultiEdit and NotebookEdit tools, or reported by Orca as changed by a shell command (`bashEditDiff`). Files changed in any other way are not counted.
- **Tests pass / fail** is shown only when a shell command looks like a test run (`npm test`, `node --test`, `pytest`, `vitest`, `jest`, `cargo test`, `go test`, `dotnet test`, ...) **and** its output ends with that runner's own summary line. Orca's hook gives no exit code and guessing from words like "fail" proved wrong in practice, so an unknown format shows nothing about tests rather than a guess. The last test run of a run counts.
- **Duration** is from the first time Pixel Base saw the agent start working to the time it finished; it is left out when Pixel Base did not see the start.
- The card **never says what the agent said or did** beyond these counts.
- It needs Orca's tool hook, which only covers **agents running in an Orca terminal** (Claude Code was checked; other agents may report different tool names and show no file count) and not agents on SSH or WSL hosts. Chat-mode agents get the quiet card (duration only) when Orca reports their start and end.
- The counts of a run in progress are saved to the plugin's own storage every couple of seconds (`storage:own`), so a restart of the worker does not lose them: the run carries on and finishes with its earlier count. A run whose agent was last active more than 20 minutes ago is not picked up again. Without the permission the counts stay in memory, and a run lost to a restart shows no card instead of a wrong one. In a development folder, any file change inside it makes Orca reload the worker, so keep test files out of it.

## Who needs you

When an agent is waiting for you or blocked, a red or amber chip appears in the title bar: **2 need you**. Click it for the list, longest wait first (`blocked · 12m`, `waiting for you · 3m`). Click a row to show that character, or **Focus** to show its terminal in Orca. The dot pulses a few times when a new agent starts needing you.

It uses only Orca's own `waiting` and `blocked` states and the time Orca says they began; nothing is guessed. **Focus** works for agents Orca reports a terminal for (Orca terminals, not chat-mode agents). In a narrow sidebar the chip takes the place of the name so it never hides behind the Usage dock.

## Run history

Every run that finishes is kept as one small record: which agent (Orca's terminal or session id), when it started and ended, how many files it changed and read, how many tool calls it made, the last test result Pixel Base could read, and Orca's outcome. The newest 300 records from the last 14 days are kept; cancelled and interrupted runs are not recorded.

- The **profile card** lists the agent's last five runs: `14:32 Done · 5 files · ✓ tests · 1m`.
- The **Activity dock** starts with today's total since local midnight: `TODAY 9 runs · 31 files · ✓ 7 ✗ 1`. Files are counted per run, so a file changed in two runs counts twice, and a one-line reply shorter than 3 seconds that read and changed nothing is not counted as a run.
- With `storage:own` the records survive a restart of the worker (and of Orca). Without it they live in memory and the dock's tooltip says so.
- A record holds **no agent name, path, command or output**: only the numbers above and Orca's own terminal or session id. It is stored in the plugin's private storage on your computer and never sent anywhere.

## Using it

- Open the **Pixel Base** panel in Orca's right sidebar. Drag to pan, scroll or use `+` / `-` to zoom, `0` or **FIT** to fit the office, **1:1** for actual size.
- Click a character, or its row in **Agents**, to open its profile. `Esc` closes it. Click a dock's header to fold or unfold it (Pixel Base remembers your choice when the panel allows it). **FIT** and `0` re-centre the office between the open docks.
- **DEMO** shows six simulated agents. It is on automatically when the panel is opened outside Orca, and off inside Orca.
- The status line (bottom left) says what is happening: `Live · 2 workspaces · 3 agents`, or what went wrong, for example `Can't read agents · capability_denied`.

## Usage: plan limits and tokens

The Usage dock has two separate parts. Do not mix them up: they measure different things.

**Plan limits** are the numbers on Orca's own Usage panel: for each signed-in agent account (Claude, Codex and the others Orca can read), the percent of the **5-hour** and **weekly** windows used and how long until each resets, plus the plan name. The header of the folded dock shows them as `5h 16% · wk 18%`. They come from `orca account list --json` (see above) and refresh every minute; Orca decides how often its own numbers update. If Orca's command-line tool cannot be found or does not answer, the dock says so instead of showing anything. It looks for `orca` next to the running Orca (and on `PATH`), and has only been checked on Windows.

**Tokens used on this computer** come from Orca's Agent Session History: today (since local midnight, plus any session still running) and the last 7 days, for the 200 most recent sessions Orca returns. They are a count, not a share of your plan, and the figure may include cached tokens. A session's whole token count is counted in the period of its last activity, so a long session that ran across midnight lands entirely in the day it last moved. If Orca returns more than 200 sessions inside the week, the dock says the numbers are partial.

**The warning.** A window used up to 70% or more shows amber, from 90% red. The chip in the dock's header then names the worst window (`Codex 5h 93%`) instead of the first account's two numbers, and the dock opens with a line such as *Nearly used up. Codex 5h window: 93% used · resets in 1h 20m*. A window whose reset time has already passed is ignored, because its percentage describes a period that is over. Orca sometimes marks an account `error` with the note "updates the next time Claude runs" while still giving its numbers; those are used when they are less than 6 hours old and their window has not reset, and the card shows how old they are.

If the dock says it needs `history:read`, approve the permission in Orca and reload the plugin (plugins that were installed before this version are asked again when they update).

## Limits

- The office has **6 desks**. When more agents are active, the ones that are busy take desks from the ones that have been idle longest; extra agents are counted in the status line (`N without a desk`).
- Up to 20 workspaces are read.
- Focus terminal needs Orca to report a terminal for the agent; otherwise the button is disabled.
- Resume session and Stop are not offered in this version. Resuming needs an extra capability (`agent:launch`) and the agents shown here are live ones; stopping would need Orca to expose a safe way to do it.
- Agents are read through Orca's plugin API, so only agents Orca itself tracks appear.

## Develop

```sh
npm install
npm run build          # bundles src/ into panel/index.html (committed: it is what Orca loads)
npm run typecheck
orca plugin validate .
orca plugin test .     # unit tests for the worker, over Orca's mock host
orca plugin dev watch . # load this folder into Orca; it reloads on every change
npm run serve          # plain-browser preview at http://localhost:5173 (demo mode)
```

Add `?debug` to the preview URL to get `window.pixelBase`, a test hook that lets you advance the simulation by hand and inject a fake Orca host.

```
src/
  main.ts      panel entry: camera, input, profile card, live/demo switch
  scene.ts     the isometric office and its furniture sprites
  character.ts pixel characters, expressions and bubbles
  sim.ts       agent behaviour (sitting, walking, idling)   nav.ts   path finding
  feed.ts      reads agents from Orca (agents.list + events) and logs state changes
  docks.ts     the Agents, Usage and Activity docks
  usage.ts     plan limit and token usage types, parsing, formatting and the limit warning
  needs.ts     which agents need you (waiting or blocked), longest first   attention.ts  the title-bar chip and its list
  history.ts   finished runs: the day's summary and an agent's recent runs
  worker.ts    the plugin worker (workspaces, plan limits, token usage, run history, focus terminal, open workspace)
  rooms.ts     room, desk and hang-out layout
```

Orca names a plugin's publisher after the GitHub owner of the repository it is installed from, so this plugin installs as `chantawatthanyaphattharin.pixel-base`. (The GitHub account used to be called `chantawat741` and the repository `isometric-pixel-art`; releases up to 0.2.0 were published under those names and installed as `chantawat741.pixel-base`; see "Upgrading from 0.2.0 or earlier" above. Both old addresses redirect to this repository.) See the [Orca plugin authoring guide](https://github.com/stablyai/orca/blob/main/docs/reference/plugin-authoring.md).

## License

[MIT](LICENSE)
