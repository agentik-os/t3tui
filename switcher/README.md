# T3 Switcher

A native macOS window (SwiftUI + WKWebView) that puts the [T3 Code](https://github.com/pingdotgg/t3code) web UI of several machines in one place, Termius style: one top bar, one tab per machine with an online dot, `⌘1`–`⌘9` to switch, `+` to add a machine.

- One persistent web view per machine, so switching is instant and each T3 keeps its own session and login.
- T3 already lists its sessions, threads, diffs and its terminal drawer, so the app does not add a second session list. Everything T3 can do in the browser works here, including the provider slash-command menu and the terminal drawer where the vendor CLIs (Claude Code, Codex, Hermès, …) run natively.
- Only Tailscale hosts are loaded (`*.ts.net`, Tailscale CGNAT addresses, `localhost`, bare MagicDNS names). Any other link opens in your browser. No telemetry.
- MCP and other OAuth Sign in buttons open the provider in the default browser. The T3 server keeps the callback on `/mcp-oauth-callback` (localhost or the tailnet host); the app does not navigate away from the T3 UI.
- Rename, pair, reload and remove are in the tab’s context menu. `⌘⇧P` opens a pairing link, `⌘⇧N` adds a machine, a menu-bar item lists the machines.

![T3 Switcher placeholder](../docs/screenshots/switcher.svg)

Replace the SVG with a real screenshot when you have one.

## Build

Needs macOS 13+, and Xcode (for the SwiftUI macros).

```sh
cd switcher
./scripts/build.sh               # builds, ad-hoc signs, installs to ~/Applications
./scripts/build.sh --no-install  # build/T3 Switcher.app only
T3SWITCHER_DEST=/Applications ./scripts/build.sh
```

## Your machines

The app ships with no machine. On a first launch it opens “Add a T3 machine”. To seed several at once, copy [`machines.example.json`](machines.example.json) to one of these paths and edit it:

1. `$T3SWITCHER_MACHINES`
2. `~/Library/Application Support/T3 Switcher/machines.json`
3. `~/.config/t3switcher/machines.json`

```json
[{ "name": "Laptop", "url": "https://laptop.your-tailnet.ts.net" }]
```

The file is only read while the app has no saved machines, and entries that are not Tailscale addresses are skipped. After that, the list lives in the app’s preferences. To start over: `defaults delete dev.t3tui.switcher machines.v1`.

On each machine T3 must be reachable over your tailnet, for example with `tailscale serve --bg --https=443 http://127.0.0.1:3773`. Then create a pairing link in that machine’s T3 and paste it with `⌘⇧P`.

## Check without a window

```sh
T3SWITCHER_MACHINES=./machines.example.json \
  "build/T3 Switcher.app/Contents/MacOS/T3Switcher" --selftest
# prints status-file:/tmp/t3switcher-status.json (one row per machine), then exits
```

## Relation to t3tui

[t3tui](../README.md) is the terminal client of the same T3 server (menu, native Claude/Codex/Hermès terminals, `/compte`, settings). T3 Switcher is the multi-machine window. They share nothing but the server, so use either or both.
