# Providers

t3tui talks to the [T3 Code](https://github.com/pingdotgg/t3code) server on `127.0.0.1:3773`. It does not embed those providers. A provider shows up in the new-session list (`n`) when T3 reports it as enabled. Claude, Codex and Hermès keep a short label; every other enabled instance is listed under its T3 display name, including OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx and any ACP agent.

Status in the matrix: **supported** (the TUI does it), **partial** (it goes through T3, with a limit noted below), **missing** (follow-up).

| Provider | session | models | effort | slash | plan | approval | attachments | mcp | resume | import | workflows |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Claude Code | supported | supported | partial | supported | supported | partial | missing | partial | supported | missing | supported |
| Codex | supported | supported | partial | supported | partial | partial | missing | partial | partial | missing | partial |
| Grok Build | supported | supported | partial | partial | partial | partial | missing | partial | partial | missing | partial |
| Grok Build (legacy ACP) | supported | supported | partial | partial | partial | partial | missing | partial | partial | missing | partial |
| OpenCode | supported | supported | partial | partial | partial | partial | missing | partial | partial | missing | partial |
| Antigravity | supported | supported | partial | partial | partial | partial | missing | partial | partial | missing | partial |
| Kiro | supported | supported | partial | partial | missing | partial | missing | partial | partial | missing | partial |
| Pi | supported | supported | partial | partial | partial | partial | missing | partial | partial | missing | partial |
| Muse Code | supported | supported | partial | partial | partial | partial | missing | partial | partial | missing | partial |
| fx | supported | supported | partial | partial | missing | partial | missing | partial | partial | missing | partial |
| ACP registry (Hermès and any other ACP agent) | supported | supported | partial | partial | partial | partial | missing | partial | supported | missing | partial |

Upstream names and drivers are T3 Code’s (`claudeAgent`, `codex`, `cursor`, `grok`, `opencode`, `antigravity`, `kiro`, `pi`, `muse`, `fx`, `acpRegistry`). Kiro and Muse only implement some permission modes on the server; fx has no plan mode. Those limits are why plan is **missing** for Kiro and fx.

## What “partial” means

- **effort.** `/effort` sends `reasoningEffort` on `thread.model-selection.set`. A provider that does not implement that option ignores it. The levels offered are `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`. A default for new t3tui sessions is the `defaultEffort` setting.
- **slash.** The palette lists commands T3 publishes for that provider (`server.refreshProviders`), plus local commands (`/model`, `/plan`, `/mode`, `/effort`, `/approve`, `/deny`, `/mcp`, `/clear`, `/rename`, `/stop`). Commands that exist only in the vendor TUI are marked `[terminal]` and offer `/terminal` for Claude.
- **plan.** `/plan` sets `thread.interaction-mode.set` to `plan` or `default`. Claude honors it. Other providers may ignore it.
- **approval.** `/mode` sets `thread.runtime-mode.set` to `approval-required`, `auto-accept-edits`, `auto` or `full-access`. Enforcement is the provider’s, inside T3. `/approve` and `/deny` send `thread.approval.respond` when the pending runtime request has an id.
- **mcp.** `/mcp` lists server names when T3 publishes them on the provider snapshot. Adding or logging in to a server stays in the native UI.
- **resume.** T3 threads stay open across disconnects. Claude background sessions attach with `claude attach`. Hermès conversations resume with `hermes --resume`. Other vendors do not get a native full-screen attach.
- **workflows.** Claude dynamic workflows and subagents are read from T3’s projection (badge, preview, running tool, todos). Other providers show the same rows when T3 records them.

A local model profile (an extra ACP instance on this machine) is just another provider. Its label and id come from `~/.config/t3tui/local.json` (`localModelLabel`, `localModelProviderId`), not from the program.

## Native terminals and `/compte`

Enter on a session opens the vendor’s own CLI inside a terminal held by the T3 server (`terminal.attach`, terminal id `native`). Tab returns to the menu; the CLI keeps running and shows up again in T3. `v` opens the T3 chat view of the same thread.

| Provider | native CLI | resume | account switch |
|---|---|---|---|
| Claude Code | `claude` with the instance’s `--settings` / `CLAUDE_CONFIG_DIR` | `--resume <native id>` | resumes when the instances share a conversation group (same `continuation.groupKey`); otherwise asks before starting a fresh conversation |
| Codex | `codex` | `codex resume <id>` | restarts; same-driver instances only |
| Hermès (ACP registry) | `hermes -p <profile>` | `hermes --resume <id>` | restarts on the other profile |
| Grok Build (legacy ACP driver `grok`) | `grok`, if on the PATH | `grok --resume <id>` | same-driver instances only |
| OpenCode | `opencode`, if on the PATH | `opencode --session <id>` | same-driver instances only |
| Kiro, Pi | `kiro-cli chat`, `pi`: new sessions only | none: an existing thread keeps the T3 chat view | |
| Grok Build (driver `cursor`), Antigravity, Muse, fx | none by default | | |

Any other CLI is declared in `local.json`. An entry is looked up by instance id, then by driver, and replaces the built-in one; `false` turns a built-in off:

```json
{
  "nativeCli": {
    "my-opencode": { "bin": ["opencode"], "args": [], "resume": ["--session", "{sid}"], "model": "--model", "label": "OpenCode" },
    "muse": { "bin": ["/opt/muse/bin/muse"], "resume": null }
  }
}
```

`resume: null` means the CLI cannot take over what T3 holds, so an existing thread keeps the chat view and only new sessions open the CLI. T3’s current Grok Build provider (driver `cursor`) runs on the Cursor SDK; its sessions are not CLI sessions, so it has no built-in entry. These CLIs were not installed on the machines used for testing, so their entries are covered by unit tests (`tests/native-cli.test.mjs`) and not by a live run.

`/compte` (alias `/account`, `Ctrl-]` in the native view) lists the instances of the **same driver** with their health. A row is greyed when the instance is excluded, suspended or its proxy is down, with the reason; it cannot be picked. Picking a row sets `thread.model-selection.set` (same model on the other instance) and pins the thread for 24 h so the rotor does not move it back; `p` toggles the pin and `/compte auto` removes it. A turn that fails on a limit is still rescued by the rotor. When the last message went unanswered, `/compte` offers to resend it.

While T3 itself is running a turn on a thread, there is no native process to attach to without forking the conversation. Enter then shows a live stream of the turn (tool calls, output, partial text) from the T3 projection; Ctrl-T stops the turn and opens the native terminal.

If a native Claude conversation is already open in another Terminal window, t3tui attaches nothing and warns, to avoid forking the conversation.

## Command parity

Three ways to reach a provider’s commands, in t3tui and in T3 Switcher (which is T3’s own web UI in a native window):

1. **Published commands.** T3 reads each provider’s slash commands and skills and publishes them (`server.refreshProviders`). t3tui lists them in the `/` palette. T3’s composer, and so T3 Switcher, lists the same set.
2. **Local commands.** t3tui adds `/model`, `/plan`, `/mode`, `/effort`, `/approve`, `/deny`, `/mcp`, `/compte`, `/clear`, `/rename`, `/stop`, `/terminal`. T3 Switcher has T3’s own model, mode and plan controls instead.
3. **Native terminal.** Everything the vendor CLI has, including commands that only exist in its interactive UI (`/login`, `/config`, `/resume`, …). In t3tui: Enter, `/terminal`, or picking a `[terminal]` command. In T3 Switcher: T3’s terminal drawer in the thread, then run the CLI.

| Provider | Published by T3 (palette, composer) | Interactive-only commands | t3tui | T3 Switcher |
|---|---|---|---|---|
| Claude Code | all slash commands and skills of the account (`/compact`, `/context`, `/cost`, `/usage`, `/init`, `/review`, …) | `/login`, `/config`, `/mcp`, `/agents`, `/memory`, `/permissions`, `/hooks`, `/resume`, `/doctor`, … | all three, `/login` opens the real terminal | published + local controls; interactive-only via the terminal drawer |
| Codex | `/compact`, `/goal`, `/feedback`, `$` skills | `/status`, `/diff`, `/review`, `/mcp`, `/approvals`, `/init`, `/mention`, `/new` | all three | same as above |
| Hermès (ACP) | `/help /model /tools /context /reset /compress /steer /queue /usage /status /version /title /undo /retry` | the rest of the Hermès TUI | all three (no hint list for the interactive-only ones; Enter opens the CLI) | published + drawer |
| Grok Build (`cursor` driver) | what the SDK publishes (none seen) | n/a: SDK session | published + local; no native CLI for the same session | published |
| Grok Build legacy (`grok` driver) | what T3 publishes | `grok` TUI | native via `grok --resume` (new in 0.6.4) | published + drawer |
| OpenCode | what T3 publishes | OpenCode TUI | native via `opencode --session` (new in 0.6.4) | published + drawer |
| Kiro | `/compact` | Kiro TUI | published + local; native for new sessions (0.6.4) | published + drawer |
| Pi | what T3 publishes | Pi TUI | published + local; native for new sessions (0.6.4) | published + drawer |
| Antigravity, Muse, fx | what T3 publishes | vendor TUI | published + local; native through `nativeCli` | published + drawer |

Checked against a live T3 server: Claude, Codex and Hermès are enabled and publish the commands above. The other providers were disabled there (their CLIs are not installed), so their published lists are empty in that check and their native entries are not live-tested.

## Follow-ups

- Attach files and images to a turn. T3 accepts attachments on `thread.turn.start`; the TUI does not upload them yet.
- Import an existing native session into a new T3 thread. `/terminal` forks a Claude conversation into a native Claude terminal; it does not import other vendors.
- Native full-screen resume for Antigravity, Muse and fx, and for Kiro and Pi threads that already exist. OpenCode and legacy Grok Build resume since 0.6.4; any CLI can be added through `nativeCli`.
- A terminal preview inside T3 Switcher. It shows T3’s own terminal drawer; t3tui is not embedded in it.
- A hint list of interactive-only Hermès commands in the t3tui palette.
- Fork a T3 thread. The current public command schema has no `thread.fork`.
- Add, remove and sign in to MCP servers from the TUI.
- Answer an approval card when this server build does not expose a request id.
- Ask the provider for the effort levels it actually accepts.
- Edit non-secret per-provider options (binary path, custom model aliases) besides enabled and the default model.
- Client-only settings (fonts, theme, send shortcut, diff layout) live in the T3 web and desktop client, not in `settings.json`.
- Steer a running dynamic workflow or subagent. The TUI shows them; it does not retarget them.
