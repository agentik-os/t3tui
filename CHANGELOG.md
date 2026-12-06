# Changelog

## 0.6.5

- **T3 Switcher: MCP Sign in.** Off-tailnet http(s) URLs (OAuth Sign in, `window.open`, `target=_blank`, or a scripted navigation) open in the default browser. The T3 callback on `/mcp-oauth-callback` stays in the app. A “MCP server failed to start” line on the home screen is no longer treated as a pairing failure.

## 0.6.4

- **T3 Switcher is in the repository.** `switcher/` holds the macOS multi-machine window (one tab per T3 server, online dots, `⌘1`–`⌘9`, pairing, menu-bar item) with a build script, English UI and a configurable machines list (`machines.json`, `$T3SWITCHER_MACHINES`, or the Add machine sheet). No host is compiled in. `switcher/scripts/test-machines.sh` tests the machines file without opening a window.
- **Native terminals for more providers.** Enter and `/terminal` open the vendor CLI for Grok Build (legacy ACP driver, `grok --resume`), OpenCode (`opencode --session`) and, for new sessions, Kiro and Pi, as soon as that CLI is on the PATH. `nativeCli` in `local.json` adds or overrides any provider by instance id or driver (`lib/native-cli.mjs`, `docs/PROVIDERS.md`).
- Command parity table per provider for t3tui and T3 Switcher (`docs/PROVIDERS.md`).
- The repository no longer tracks `*.bak-*` files.

## 0.6.3

- Tab in a native terminal returns to the menu after 200 ms instead of 350 ms (Tab Tab still sends a real tab).

## 0.6.2

- **Live stream of a T3-driven turn.** While T3 itself runs the agent (no native terminal), the chat view now shows the work as it happens, in the style of the vendor CLI: `⏺ Bash(…)` with `⎿` output, tool calls, file edits, reasoning, partial answer text, retries and errors. It reads the T3 projection (the same source as the web app) every 0.7 s and only redraws on change. Ctrl-T takes over in the native terminal (it stops the T3 turn first). Enter on a running session opens this view instead of a prompt.
- A Claude account whose seat proxy is down is no longer proposed by default in the new-session form; the first account that answers is.
- Option 1 of `n` is described as the live native CLI.

## 0.6.1

- `update --push` finds an existing install on a remote host even when its launcher is a symlink in a legacy prefix (a shell-agnostic scan of `~/*/bin/t3tui`), instead of reporting “non installé”.

## 0.6.0

- **Native terminals.** Enter on a session opens the real vendor CLI (Claude Code, Codex, Hermès) inside a terminal that the T3 server holds: same account or `CLAUDE_CONFIG_DIR` as the thread, same native conversation id (`--resume` / `resume`). Tab returns to the menu and the CLI keeps running. `v` opens the T3 chat view. New sessions from `n` default to the native CLI (Ctrl-T in the form switches to the T3 chat).
- A T3 thread and its native session are one row. If the same Claude conversation is already open in another terminal, t3tui warns instead of forking it.
- **`/compte` (alias `/account`)**, also `Ctrl-]` in the native view: lists the instances of the same driver with health (5 h / week %, limited, excluded, suspended and why), switches the thread with `thread.model-selection.set` (same model), pins it so the rotor does not move it back (`p`, or `/compte auto` to release), and can resend the last unanswered message. In the native view it restarts the CLI on the new account and resumes when the accounts share a conversation store.
- Terminal-only commands such as `/login` typed in the chat view jump to the native terminal and run there.
- Rotation: a stale snapshot from the account proxy (older than 30 min) is "unknown", not an expired login. `rotor status` and `doctor` say so and probe the seat proxy; seats whose proxy is down are skipped by the rotor.
- Archiving or deleting a session also closes its native terminal.

## 0.5.0

First release intended for a public snapshot.

- Document the relationship with T3 Code: a companion client of the server, not a fork, under the MIT license (`NOTICE`).
- Move machine profiles, hosts, account labels and the optional jobs plugin into gitignored local config (`~/.config/t3tui/local.json`, `install/profiles/example.env`).
- Add a Settings screen (`O`) and `t3tui settings list|get|set|reset`.
- List every enabled T3 provider in the new-session menu, and add `/mode`, `/effort`, `/approve`, `/deny` and `/mcp`.
- Add `docs/PROVIDERS.md`, `docs/SETTINGS.md`, `CONTRIBUTING.md`, `SECURITY.md` and a GitHub Actions workflow.
- Add `scripts/new-public-snapshot.sh`. The private history should not be made public; publish a squashed snapshot instead.
- Install prefix defaults to `$XDG_DATA_HOME/t3tui` or `~/.local/share/t3tui`, overridable with `T3TUI_PREFIX` or `local.json`. An existing install is picked up from the launcher symlink or that variable, not from a name in the source.
- Jobs command names come only from the jobs plugin config.

Versions through 0.4.8 were private installs and are not repeated here.
