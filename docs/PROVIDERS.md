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
| Other drivers | none: Enter opens the T3 chat view | | |

`/compte` (alias `/account`, `Ctrl-]` in the native view) lists the instances of the **same driver** with their health. A row is greyed when the instance is excluded, suspended or its proxy is down, with the reason; it cannot be picked. Picking a row sets `thread.model-selection.set` (same model on the other instance) and pins the thread for 24 h so the rotor does not move it back; `p` toggles the pin and `/compte auto` removes it. A turn that fails on a limit is still rescued by the rotor. When the last message went unanswered, `/compte` offers to resend it.

While T3 itself is running a turn on a thread, there is no native process to attach to without forking the conversation. Enter then shows a live stream of the turn (tool calls, output, partial text) from the T3 projection; Ctrl-T stops the turn and opens the native terminal.

If a native Claude conversation is already open in another Terminal window, t3tui attaches nothing and warns, to avoid forking the conversation.

## Follow-ups

- Attach files and images to a turn. T3 accepts attachments on `thread.turn.start`; the TUI does not upload them yet.
- Import an existing native session into a new T3 thread. `/terminal` forks a Claude conversation into a native Claude terminal; it does not import other vendors.
- Native full-screen resume for OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse and fx.
- Fork a T3 thread. The current public command schema has no `thread.fork`.
- Add, remove and sign in to MCP servers from the TUI.
- Answer an approval card when this server build does not expose a request id.
- Ask the provider for the effort levels it actually accepts.
- Edit non-secret per-provider options (binary path, custom model aliases) besides enabled and the default model.
- Client-only settings (fonts, theme, send shortcut, diff layout) live in the T3 web and desktop client, not in `settings.json`.
- Steer a running dynamic workflow or subagent. The TUI shows them; it does not retarget them.
