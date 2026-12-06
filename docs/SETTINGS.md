# Settings

`O` in the session list opens **Réglages**. `Tab` or `Esc` returns to the list. `Esc` inside an agent session is still passed through to the agent; it does not open or leave settings.

The screen reads and writes T3 Code’s own files:

| File | What |
|---|---|
| `~/.t3/userdata/settings.json` | Server settings (permission mode, default model, git, browser access, …) |
| `~/.t3/userdata/keybindings.json` | T3 keybindings (`{ "key", "command", "when?" }`) |
| `~/.config/t3tui/config.json` | t3tui-only `defaults.effort` |

Secret-bearing keys (tokens, speech credentials, provider environment variables) are not listed and are rejected. A write copies the previous file under `~/.config/t3tui/backups/`.

## CLI

```sh
t3tui settings list
t3tui settings get defaultRuntimeMode
t3tui settings set defaultRuntimeMode auto
t3tui settings set defaultModelSelection "codex gpt-5"
t3tui settings set --project PROJECT_ID defaultRuntimeMode approval-required
t3tui settings reset defaultRuntimeMode
t3tui settings set keybindings '[{"key":"mod+g","command":"terminal.toggle"}]'
t3tui settings set provider.codex.enabled false
```

`reset` deletes the key so T3’s decoding default applies again. For keybindings, reset removes the file; T3 restores its defaults on startup.

Values:

- booleans: `true`/`false`, `on`/`off`, `yes`/`no`
- permission mode: `approval-required`, `auto-accept-edits`, `auto`, `full-access` (T3’s default is `full-access`)
- model: `<instanceId> <model>`, or `null` to clear
- effort (`defaultEffort`): `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`

## Keys on the screen

| Key | Action |
|---|---|
| Up / Down | Move |
| Enter | Toggle a boolean, pick an enum, or edit text |
| `d` | Reset the selected key to the default (asks first) |
| `r` | Reload from disk |
| Tab, Esc | Back to the session list |

New Terminal T3 sessions and `t3tui new term` use `defaultRuntimeMode`. New agent sessions started from t3tui apply `defaultEffort` with `thread.model-selection.set` after the thread exists. Threads T3 itself creates use whatever is in `settings.json`.

## Project overrides

These keys can be set per project with `--project`: `defaultRuntimeMode`, `defaultModelSelection`, `fallbackModelSelection`, `branchNamePrefix`, `branchNameInstructions`, `threadTitleInstructions`, `enableAgentBrowserAccess`, `defaultAutoPull`, `responseStreamingMode`, `branchNamingMode`. They are stored in `projectSettingsOverrides`.

## Not in this screen

Fonts, theme, send shortcut and diff layout are client settings in the T3 web and desktop apps. Per-provider sign-in and the rotation order stay on the Providers screen (`P`).
