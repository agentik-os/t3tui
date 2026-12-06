# Contributing

Node 22 or newer. There is no package install step.

```sh
node scripts/check-syntax.mjs
node --test
bash -n install/install.sh
python3 -m py_compile install/lib/settings.py lib/seat-health.py lib/tabproxy.py
python3 scripts/check-public-tree.py
```

The program is plain JavaScript. `node --check` is the syntax check CI runs. Tests use `node:test` and temporary directories; they do not need a running T3.

Do not commit `~/.config/t3tui/`, `install/profiles/local/` or `config/local.json`. Hostnames, account names, tokens and tailnet addresses belong in that local file. `scripts/check-public-tree.py` fails the build if a tracked file contains the private identifiers from the original install.

A behavior change should keep the existing keys: Tab returns to the menu, Esc is passed through to an agent.
