# t3tui

Terminal session menu for [T3 Code](https://github.com/pingdotgg/t3code). t3tui is a companion of that server, not a fork of its source: it lists threads, starts providers T3 already runs, and edits T3’s own settings. Threads you create here also show up in T3’s web UI and on a paired phone. Leaving the menu does not stop them.

T3 Code is MIT, Copyright 2026 T3 Tools Inc. t3tui is MIT as well. See [NOTICE](NOTICE).

![Session list placeholder](docs/screenshots/list.svg)

![Settings placeholder](docs/screenshots/settings.svg)

![T3 Switcher placeholder](docs/screenshots/switcher.svg)

Replace the SVGs in `docs/screenshots/` with terminal captures when you have them.

## What is in this repository

| Part | Where | What it is |
|---|---|---|
| t3tui | `t3tui.mjs`, `lib/` | terminal session menu: sessions, native Claude / Codex / Hermès terminals, `/compte`, account rotation, settings, live stream |
| T3 Switcher | `switcher/` | macOS app, several T3 servers in one window, one tab per machine ([switcher/README.md](switcher/README.md)) |
| Installer | `install/` | per-machine profile, login hook, launchd rotor |
| Docs | `docs/` | providers and command parity, settings, jobs, design |

## Install

Node 22 or newer, `python3`, `sqlite3`, and T3 Code with its service on `127.0.0.1:3773`.

```sh
git clone <this-repo> ~/src/t3-tui
cd ~/src/t3-tui
cp install/profiles/example.env ~/.config/t3tui/profiles/my-mac.env
# edit the copy: name, optional seats, optional Hermes
./install/install.sh --profile my-mac --dry-run
./install/install.sh --profile my-mac
t3tui --setup          # writes ~/.config/t3tui/token (mode 0600), never prints it
```

The installer symlinks `t3tui` into `$XDG_DATA_HOME/t3tui/bin` or `~/.local/share/t3tui/bin` (or `T3TUI_PREFIX` / the prefix already recorded for this machine) and can append a zsh login hook. The hook opens the menu on SSH, and in local Terminal windows when `~/.config/t3tui/local-on` exists. It does not start inside tmux, agent shells, or a window that already has a typed command.

```sh
touch ~/.config/t3tui/off    # do not open the menu at login
T3TUI=0                      # skip it once
```

Copy [`config/local.example.json`](config/local.example.json) to `~/.config/t3tui/local.json` for a default provider, a fleet list for `t3tui doctor --fleet`, a local-model label, or the optional [jobs plugin](docs/JOBS.md). That file is gitignored.

## Keys

| Where | Key | Action |
|---|---|---|
| chat, native terminal, forms | `Tab` | back to the menu (sessions keep running) |
| native terminal | `Tab Tab` within 350 ms (`T3TUI_TAB_MS`) | send a real Tab |
| agent session | `Esc`, `Shift+Tab` | passed through to the agent |
| list | `Tab` | reopen the last session |
| list | Enter, `n`, `H`, `P`, `O`, `v`, `?` | open, new, Hermès, providers, settings, preview, help |
| chat | `/` or `$` | command palette for that provider |

`T3TUI_TABPROXY=0` turns off the Tab proxy.

## Providers

`n` starts Claude (a T3 thread), a native Claude terminal, Codex, Hermès, every other provider T3 has enabled, a T3-held shell, or a local shell. Details and the feature matrix: [docs/PROVIDERS.md](docs/PROVIDERS.md).

In a thread: `/model`, `/plan`, `/mode`, `/effort`, `/approve`, `/deny`, `/mcp`, `/compte` (switch account), `/terminal` (Claude). Enter opens the native CLI, `v` the chat view.

## T3 Switcher (macOS)

```sh
cd switcher && ./scripts/build.sh      # installs ~/Applications/T3 Switcher.app
```

One window, one tab per machine, each tab is that machine’s T3 over Tailscale. Put your machines in `~/.config/t3switcher/machines.json` (see `switcher/machines.example.json`) or add them in the app. [switcher/README.md](switcher/README.md).

## Settings

`O` in the list, or:

```sh
t3tui settings list
t3tui settings get defaultRuntimeMode
t3tui settings set defaultRuntimeMode auto
t3tui settings reset defaultRuntimeMode
```

[docs/SETTINGS.md](docs/SETTINGS.md).

## Update

```sh
t3tui version
t3tui doctor
t3tui doctor --fleet          # hosts from T3TUI_FLEET, config.json, or local.json
t3tui update                  # fast-forward to the newest vX.Y.Z tag
t3tui update --bundle FILE    # same, from a git bundle
t3tui update --push host…     # send the bundle and update those hosts
```

## Layout

- `t3tui.mjs` — the menu
- `lib/` — rotation, optional jobs, release, settings, local config
- `install/` — installer and `profiles/example.env`
- `switcher/` — T3 Switcher, the macOS multi-machine app (`switcher/scripts/build.sh`)
- `docs/` — providers, settings, jobs, publishing

Design notes: [docs/DESIGN.md](docs/DESIGN.md). Publishing a public repository from a clean snapshot: [docs/PUBLISHING.md](docs/PUBLISHING.md).
