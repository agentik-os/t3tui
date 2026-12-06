#!/bin/bash
# Build a one-commit snapshot suitable for a NEW public repository.
# Does not push, does not add a remote, and does not change this clone's history.
# Do not flip the private repository public: its history still has machine names,
# account labels and tailnet hostnames. Publish the snapshot instead.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="${1:-}"
[ -n "$DEST" ] || { echo "usage: scripts/new-public-snapshot.sh DEST_DIR" >&2; exit 2; }
if [ -e "$DEST" ] && [ -n "$(ls -A "$DEST" 2>/dev/null || true)" ]; then
  echo "refusing to write into a non-empty directory: $DEST" >&2
  exit 2
fi
python3 "$ROOT/scripts/check-public-tree.py"
mkdir -p "$DEST"
git -C "$ROOT" archive --format=tar HEAD | tar -x -C "$DEST"
git -C "$DEST" init -q -b main
git -C "$DEST" add -A
git -C "$DEST" -c user.name='t3tui' -c user.email='t3tui@localhost' commit -q -m "t3tui public snapshot"
echo "Snapshot commit created in $DEST (1 commit, branch main)."
echo "Create an empty public repository yourself, then from $DEST:"
echo "  git remote add origin <url> && git push -u origin main"
echo "This script did not push and did not publish anything."
