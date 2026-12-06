# Jobs plugin

The Jobs screen (`J`) is optional. It stays hidden, in the sense that `J` explains it is not configured, until `~/.config/t3tui/local.json` has a `jobs` object or `T3TUI_JOBS_HOST` is set together with that object.

```json
{
  "jobs": {
    "binDir": "/absolute/path/to/bin",
    "pathEntry": "$HOME/path/to/bin",
    "unitsBin": "units",
    "gatewayBin": "gateway-restart",
    "gatewayNames": ["main"],
    "gatewayPattern": "^gateway(?!restart)",
    "criticalPattern": "^(gateway|watch)$",
    "reportDir": "/absolute/path/to/logs",
    "reportPrefix": "gateway-restart-"
  }
}
```

`unitsBin status` must print a header and rows shaped like `name runs=N fail=N exit=N state last=N`. Actions are `start`, `stop`, `restart`, `reload`. Names that match `gatewayPattern` restart through `gatewayBin` with `--dry-run` first, then a second strict confirm. Names that match `criticalPattern` also require a strict `y`. Reports are read only when the path stays inside `reportDir` and the file name starts with `reportPrefix`.

An existing private install fills this object once from the last private tag, into the gitignored local file, so that machine keeps its current commands. A new install leaves `jobs` null.

Hermès cron and gateway actions on a read-only machine (`~/.config/t3tui/hermes-readonly` or `T3TUI_HERMES_READONLY=1`) use the same plugin, or an executable named by `T3TUI_JOB_ADAPTER` / `~/.config/t3tui/job-adapter`. The adapter is invoked as `adapter <action> <target>`.

```sh
t3tui jobs
t3tui jobs restart <unit> --yes
```

Gateway units are refused on the CLI. Use `J` then `G` so the dry-run is shown first. Every action is appended to `~/.config/t3tui/actions.log`.

Profiles with `GUARDED=1` refuse installer changes unless you pass `--allow-guarded`.
