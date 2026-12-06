# Changelog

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
