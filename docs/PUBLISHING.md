# Publishing a public repository

t3tui is a companion of [T3 Code](https://github.com/pingdotgg/t3code) (MIT, Copyright 2026 T3 Tools Inc.). It is not a fork of that repository: it does not vendor T3’s source. It speaks to the local server (HTTP, WebSocket RPC, and a read-only SQLite snapshot). This repository can use the MIT license, with the attribution in `NOTICE`.

## Do not flip the private repository public

`gitleaks` 8.30.0 reported no credential material in the 25 commits of the private history or in the tree. A separate scan did find private identifiers in that history: an email domain in `install/install.sh`, and a tailnet hostname in an install note, in `install/install.sh`, and in two profile files. Host names, account labels and paths also lived in those commits. Deleting them in a later commit does not remove them from history.

Publish a new repository from a squashed snapshot:

```sh
scripts/new-public-snapshot.sh /path/to/empty-dir
```

The script checks the tracked tree, exports `HEAD` as a single commit, and stops. It does not add a remote and it does not push. Create the empty public repository yourself, then push that directory’s `main`.

Before tagging a release on machines that already run a private install, open t3tui once from its installed symlink (or set `T3TUI_PREFIX` to that install directory and run `node lib/legacy-import.mjs`). When that directory already holds the install and this clone still has tag `v0.4.8`, the import writes `~/.config/t3tui/local.json` and copies the machine profile to `~/.config/t3tui/profiles/`. Those files are outside git. After that, a history rewrite does not change runtime behavior. New installs use `$XDG_DATA_HOME/t3tui` or `~/.local/share/t3tui`.

## Scan again

```sh
gitleaks detect --source . --redact --log-opts="--all"
gitleaks detect --source . --no-git --redact
python3 scripts/check-public-tree.py
```

Do not paste match text into issues or pull requests. The tree check prints rule name, count and path only.
