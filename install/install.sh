#!/bin/bash
# t3tui installer: idempotent T3 Code setup for this machine.
#   ./install.sh                     install / repair the selected profile
#   ./install.sh --dry-run           show what would change, change nothing
#   ./install.sh --profile NAME      profile file (see below)
#   ./install.sh --only greeting,t3tui
#   ./install.sh --uninstall [--only ...]
#   ./install.sh pair <device-label>  T3 pairing link, mode 0600 (path only is printed)
# Profile lookup: $T3TUI_PROFILE_FILE, ~/.config/t3tui/profiles/NAME.env,
# install/profiles/local/NAME.env (gitignored), install/profiles/NAME.env.
# Copy install/profiles/example.env to start. A private install keeps its profile
# in ~/.config/t3tui/profiles after the one-time import.
# Never prints or commits a secret.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; REPO="$(dirname "$HERE")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$HOME/.local/node/bin:$HOME/.local/share/fnm/aliases/default/bin:$HOME/.fnm/aliases/default/bin:$PATH"
cfg_get() { command -v node >/dev/null 2>&1 && node "$REPO/lib/legacy-import.mjs" --get "$1" 2>/dev/null || true; }
discover_prefix() {
  if [ -n "${T3TUI_PREFIX:-}" ]; then printf '%s\n' "$T3TUI_PREFIX"; return; fi
  local cmd dir
  cmd=$(command -v t3tui 2>/dev/null || true)
  if [ -n "$cmd" ] && [ -L "$cmd" ]; then
    dir=$(dirname "$cmd")
    if [ "$(basename "$dir")" = bin ]; then dirname "$dir"; return; fi
  fi
}
DRY=0; PROFILE=""; ONLY=""; UNINSTALL=0; INC_SERVICE=0; INC_SYSTEM=0; GUARD_OK=0; CMD=""
STEPS="node t3 service-env service tailscale somaxconn tunnel seats hermes t3tui token readonly greeting localmenu claude-md rotation rotor mcp"
while [ $# -gt 0 ]; do
  case "$1" in
    -n|--dry-run) DRY=1;; --profile) shift; PROFILE="${1:-}";; --only) shift; ONLY="${1:-}";;
    --uninstall) UNINSTALL=1;; --include-service) INC_SERVICE=1;; --include-system) INC_SYSTEM=1;;
    --allow-guarded) GUARD_OK=1;; --list) echo "$STEPS"; exit 0;;
    -h|--help) sed -n '2,12p' "$0"; exit 0;;
    pair) CMD=pair; shift; PAIR_LABEL="${1:-}";;
    *) echo "unknown argument: $1 (see --help)" >&2; exit 2;;
  esac; shift
done
detect_profile() {
  if [ -n "${T3TUI_PROFILE:-}" ]; then printf '%s\n' "$T3TUI_PROFILE" | tr 'A-Z' 'a-z'; return; fi
  if [ -f "$HOME/.config/t3tui/profile" ]; then tr 'A-Z' 'a-z' < "$HOME/.config/t3tui/profile" | head -1 | tr -d '[:space:]'; return; fi
  printf '%s\n' example
}
profile_file() {
  local name="$1" f
  for f in ${T3TUI_PROFILE_FILE:+"$T3TUI_PROFILE_FILE"} "$HOME/.config/t3tui/profiles/$name.env" "$HERE/profiles/local/$name.env" "$HERE/profiles/$name.env"; do
    [ -n "$f" ] && [ -f "$f" ] && { printf '%s\n' "$f"; return 0; }
  done
  return 1
}
[ -n "$PROFILE" ] || PROFILE="$(detect_profile)"
PFILE="$(profile_file "$PROFILE")" || { echo "no profile '$PROFILE'. Copy install/profiles/example.env to ~/.config/t3tui/profiles/$PROFILE.env" >&2; exit 2; }
# shellcheck disable=SC1090
. "$PFILE"
if [ -z "${PREFIX:-}" ]; then PREFIX="$(discover_prefix)"; fi
if [ -n "${PREFIX:-}" ]; then export T3TUI_PREFIX="$PREFIX"; fi
file_prefix="$(cfg_get prefix)"
if [ -n "$file_prefix" ]; then PREFIX="$file_prefix"; fi
[ -n "${PREFIX:-}" ] || PREFIX="${XDG_DATA_HOME:-$HOME/.local/share}/t3tui"
ROTOR_LABEL="${ROTOR_LABEL:-$(cfg_get launchd.rotorLabel)}"; [ -n "$ROTOR_LABEL" ] || ROTOR_LABEL=com.t3tui.rotor
TUNNEL_LABEL="${TUNNEL_LABEL:-$(cfg_get launchd.tunnelLabel)}"; [ -n "$TUNNEL_LABEL" ] || TUNNEL_LABEL=com.t3tui.seat-tunnel
SOMAX_LABEL="${SOMAXCONN_LABEL:-$(cfg_get launchd.somaxconnLabel)}"; [ -n "$SOMAX_LABEL" ] || SOMAX_LABEL=com.t3tui.sysctl-somaxconn
export PATH="$PREFIX/bin:$PATH"
GUARDED="${GUARDED:-0}"; ROTATION="${ROTATION:-}"; ROTATION_ALLOW="${ROTATION_ALLOW:-}"; ROTOR="${ROTOR:-0}"; LOCAL_ACCOUNT="${LOCAL_ACCOUNT:-}"; LOCAL_MENU="${LOCAL_MENU:-0}"
DAY="$(date +%Y-%m-%d)"; TS="$(date +%Y%m%d-%H%M%S)"
LOGDIR="$PREFIX/setup/$DAY/t3-install"; mkdir -p "$LOGDIR"
LOG="$LOGDIR/$([ $DRY = 1 ] && echo dryrun || ([ $UNINSTALL = 1 ] && echo uninstall || echo install))-$TS.log"
BK="$PREFIX/backups/t3-install-$TS"; MANIFEST="$PREFIX/t3-install/manifest.txt"; mkdir -p "$(dirname "$MANIFEST")"; touch "$MANIFEST"
exec > >(tee -a "$LOG") 2>&1
N_OK=0; N_CHG=0; N_TODO=0; N_FAIL=0
say()  { printf '%s\n' "$*"; }
ok()   { N_OK=$((N_OK+1));   printf '  \033[32m✓\033[0m %-11s %s\n' "$1" "$2"; }
chg()  { N_CHG=$((N_CHG+1)); printf '  \033[33m%s\033[0m %-11s %s\n' "$([ $DRY = 1 ] && echo '→' || echo '+')" "$1" "$([ $DRY = 1 ] && echo "would: $2" || echo "$2")"; }
todo() { N_TODO=$((N_TODO+1)); printf '  \033[35m!\033[0m %-11s %s\n' "$1" "$2"; }
fail() { N_FAIL=$((N_FAIL+1)); printf '  \033[31m✗\033[0m %-11s %s\n' "$1" "$2"; }
run()  { [ $DRY = 1 ] && return 0; "$@"; }
backup() { [ $DRY = 1 ] && return 0; [ -e "$1" ] || return 0; mkdir -p "$BK"; cp -p "$1" "$BK/$(echo "$1" | sed "s|$HOME/||; s|/|__|g")"; echo "$BK/$(echo "$1" | sed "s|$HOME/||; s|/|__|g")"; }
record() { [ $DRY = 1 ] && return 0; printf '%s|%s|%s|%s\n' "$TS" "$1" "$2" "${3:--}" >> "$MANIFEST"; }
want() { [ -z "$ONLY" ] && return 0; case ",$ONLY," in *",$1,"*) return 0;; esac; return 1; }
T3="$HOME/.local/bin/t3"; SETTINGS="$HOME/.t3/userdata/settings.json"; SVC_ENV="$HOME/.t3/service.env"
TSBIN=/Applications/Tailscale.app/Contents/MacOS/Tailscale; [ -x "$TSBIN" ] || TSBIN="$(command -v tailscale || echo tailscale)"
SEATS_DIR="${SEATS_DIR:-$(cfg_get paths.seatsDir)}"; [ -n "$SEATS_DIR" ] && [ -d "$SEATS_DIR" ] || SEATS_DIR="$HOME/.config/t3tui/seats"
py() { /usr/bin/python3 "$@"; }

# ───────────── steps ─────────────
# Trouve un Node >= 22 déjà présent. N'installe rien si on en a un (évite un second Node Homebrew
# qui éclipserait un Node déjà géré (fnm, par exemple).
# Forcer un binaire : T3TUI_NODE=/chemin/vers/node  (NODE=… accepté s'il pointe vers un exécutable).
find_node() {
  local c latest
  for c in "${T3TUI_NODE:-}" "${NODE:-}" "$(command -v node 2>/dev/null)" \
           "$HOME/.local/node/bin/node" /opt/homebrew/bin/node /usr/local/bin/node \
           "$HOME/.local/share/fnm/aliases/default/bin/node" "$HOME/.fnm/aliases/default/bin/node"; do
    [ -n "$c" ] && [ -x "$c" ] && [ -f "$c" ] || continue
    echo "$c"; return 0
  done
  latest="$(ls -1d "$HOME"/.local/share/fnm/node-versions/v*/installation/bin/node "$HOME"/.fnm/node-versions/v*/installation/bin/node 2>/dev/null | sort -V | tail -1)"
  [ -n "$latest" ] && [ -x "$latest" ] && { echo "$latest"; return 0; }
  return 1
}
node_major() { "$1" -p 'process.versions.node.split(".")[0]' 2>/dev/null; }
step_node() {
  local bin v
  bin="$(find_node || true)"
  if [ -n "$bin" ]; then
    v="$(node_major "$bin")"
    if [ -n "$v" ] && [ "$v" -ge 22 ]; then
      export PATH="$(dirname "$bin"):$PATH"
      ok node "node $("$bin" -v) ($bin)"
      return
    fi
    todo node "trouvé $bin (v$("$bin" -v 2>/dev/null || echo ?)) : Node 22+ requis ; T3TUI_NODE=/chemin/vers/node pour en forcer un autre"
    return
  fi
  if [ -n "${T3TUI_NODE:-}" ]; then todo node "T3TUI_NODE=$T3TUI_NODE introuvable ou non exécutable"; return; fi
  if command -v brew >/dev/null; then chg node "brew install node (aucun Node 22+ trouvé)"; run brew install node >/dev/null && [ $DRY = 0 ] && ok node "node $(node -v) ($(command -v node))"
  else todo node "Node 22+ missing and no Homebrew: install Node 22+ or set T3TUI_NODE, then re-run"; fi
}
step_t3() {
  if [ -x "$HOME/.t3/runtime/versions/$T3_VERSION/t3" ] && [ -x "$T3" ]; then ok t3 "T3 Code $T3_VERSION ($T3)"; return; fi
  local have; have="$(ls "$HOME/.t3/runtime/versions" 2>/dev/null | sort -V | tail -1)"
  if [ -n "$have" ] && [ -x "$T3" ]; then ok t3 "T3 Code $have installed (profile pins $T3_VERSION; upgrade with: t3 update)"; return; fi
  chg t3 "install T3 Code $T3_VERSION (curl -fsSL https://t3.codes/install.sh | sh)"
  [ $DRY = 1 ] || curl -fsSL https://t3.codes/install.sh | T3CODE_VERSION="$T3_VERSION" sh || fail t3 "T3 install failed"
}
# Never write T3CODE_TAILSCALE_SERVE=false: that would break an existing tailscale serve
# Profiles with SERVICE_ENV=0 skip this step entirely so an existing tailscale serve is left alone.
step_service_env() {
  if [ "${SERVICE_ENV:-1}" = 0 ]; then ok service-env "skipped by this profile (existing $SVC_ENV left untouched, including T3CODE_TAILSCALE_SERVE)"; return; fi
  local want_label="T3 $NAME" missing="" kv k
  for kv in "T3CODE_HOST=127.0.0.1" "T3CODE_PORT=3773" "T3CODE_ENVIRONMENT_LABEL=$want_label"; do
    grep -qxF "$kv" "$SVC_ENV" 2>/dev/null || missing="$missing $kv"
  done
  if [ "$TAILSCALE_SERVE" = 1 ]; then
    grep -qxF "T3CODE_TAILSCALE_SERVE=true" "$SVC_ENV" 2>/dev/null || missing="$missing T3CODE_TAILSCALE_SERVE=true"
  elif grep -qxF "T3CODE_TAILSCALE_SERVE=true" "$SVC_ENV" 2>/dev/null; then
    : # already on — never flip to false
  else
    local st=""; st="$("$TSBIN" serve status 2>/dev/null || true)"
    if echo "$st" | grep -q 'proxy http://127.0.0.1:3773'; then
      missing="$missing T3CODE_TAILSCALE_SERVE=true"
      ok service-env "tailscale serve is in use: will keep/set T3CODE_TAILSCALE_SERVE=true (never false)"
    fi
  fi
  [ -z "$missing" ] && { ok service-env "$SVC_ENV (127.0.0.1:3773, label '$want_label')"; return; }
  chg service-env "set${missing} in $SVC_ENV"
  [ $DRY = 1 ] && return; mkdir -p "$(dirname "$SVC_ENV")"; local b; b="$(backup "$SVC_ENV")"; record file "$SVC_ENV" "${b:--}"
  for kv in $missing; do k="${kv%%=*}"; touch "$SVC_ENV"; grep -v "^$k=" "$SVC_ENV" > "$SVC_ENV.tmp" || true; echo "$kv" >> "$SVC_ENV.tmp"; mv "$SVC_ENV.tmp" "$SVC_ENV"; done
  NEED_RESTART=1
}
step_service() {
  local code; code="$(curl -s -m 4 -o /dev/null -w '%{http_code}' http://127.0.0.1:3773/ 2>/dev/null || true)"
  local ss; ss="$("$T3" service status 2>/dev/null)"
  if echo "$ss" | grep -q 'installed' && [ -f "$HOME/Library/LaunchAgents/com.t3tools.t3code.service.plist" ]; then
    if [ "${NEED_RESTART:-0}" = 1 ]; then chg service "t3 service restart (service.env changed)"; run "$T3" service restart >/dev/null 2>&1; return; fi
    if [ "$code" != "000" ] && [ -n "$code" ]; then ok service "LaunchAgent com.t3tools.t3code.service up on 127.0.0.1:3773"; else chg service "t3 service restart (installed but not answering)"; run "$T3" service restart >/dev/null 2>&1; fi
    return
  fi
  chg service "t3 service install (LaunchAgent com.t3tools.t3code.service)"; run "$T3" service install && record service t3 -
}
step_tailscale() {
  [ "$TAILSCALE_SERVE" = 1 ] || { ok tailscale "not used by this profile"; return; }
  local st; st="$("$TSBIN" serve status 2>/dev/null)"
  if echo "$st" | grep -q 'proxy http://127.0.0.1:3773'; then ok tailscale "tailscale serve / -> 127.0.0.1:3773 (tailnet only)"; return; fi
  chg tailscale "tailscale serve --bg http://127.0.0.1:3773 (tailnet only, no funnel)"; run "$TSBIN" serve --bg http://127.0.0.1:3773 >/dev/null && record tailscale serve -
}
step_somaxconn() {
  [ "$SOMAXCONN" = 1 ] || { ok somaxconn "not used by this profile"; return; }
  local P="/Library/LaunchDaemons/$SOMAX_LABEL.plist" cur; cur="$(sysctl -n kern.ipc.somaxconn)"
  if [ -f "$P" ] && [ "$cur" -ge 1024 ]; then ok somaxconn "LaunchDaemon present, kern.ipc.somaxconn=$cur"; return; fi
  if sudo -n true 2>/dev/null; then
    chg somaxconn "install $P and set kern.ipc.somaxconn=1024 (was $cur)"
    [ $DRY = 1 ] || { local tmp; tmp="$(mktemp)"; sed -e "s|__LABEL__|$SOMAX_LABEL|g" "$HERE/files/com.t3tui.sysctl-somaxconn.plist" > "$tmp"; sudo install -m 644 -o root -g wheel "$tmp" "$P" && sudo launchctl bootstrap system "$P" 2>/dev/null; rm -f "$tmp"; sudo sysctl -w kern.ipc.somaxconn=1024 >/dev/null; record system somaxconn -; }
  else
    todo somaxconn "needs an admin password once (kern.ipc.somaxconn=$cur). Run in a terminal on this Mac:"
    say "               sed -e \"s|__LABEL__|$SOMAX_LABEL|g\" $HERE/files/com.t3tui.sysctl-somaxconn.plist | sudo install -m 644 -o root -g wheel /dev/stdin $P && sudo launchctl bootstrap system $P && sudo sysctl -w kern.ipc.somaxconn=1024"
  fi
}
step_tunnel() {
  [ "$SEAT_TUNNEL" = 1 ] || { ok tunnel "seat proxy is local on this Mac (no tunnel)"; return; }
  local L="$TUNNEL_LABEL" P="$HOME/Library/LaunchAgents/$L.plist"
  if [ -z "$TUNNEL_HOST" ]; then todo tunnel "SEAT_TUNNEL=1 but TUNNEL_HOST is empty"; return; fi
  if [ -f "$P" ] && launchctl print "gui/$(id -u)/$L" >/dev/null 2>&1; then ok tunnel "LaunchAgent $L (ssh -L 8790 -> $TUNNEL_HOST)"; return; fi
  chg tunnel "LaunchAgent $L: ssh -N -L 127.0.0.1:8790:127.0.0.1:8790 $TUNNEL_HOST (tailnet only)"
  [ $DRY = 1 ] && return
  sed -e "s|__HOST__|$TUNNEL_HOST|g" -e "s|__HOME__|$HOME|g" -e "s|__LABEL__|$L|g" "$HERE/files/com.t3tui.seat-tunnel.plist" > "$P"
  launchctl bootstrap "gui/$(id -u)" "$P" 2>/dev/null; record launchagent "$P" -
}
step_seats() {
  [ -n "$SEATS" ] || { ok seats "no Claude seat providers in this profile"; return; }
  local domain token origin added=0 present=0 code
  domain="${SEAT_DOMAIN:-$(cfg_get seat.emailDomain)}"; token="${SEAT_TOKEN:-$(cfg_get seat.authToken)}"
  origin="${SEAT_PROXY:-http://127.0.0.1:8790}"; origin="${origin%/}"
  [ -n "$domain" ] && [ -n "$token" ] || { todo seats "set SEAT_DOMAIN and SEAT_TOKEN (or seat.emailDomain and seat.authToken in local config)"; return; }
  for s in $SEATS; do
    if py "$HERE/lib/settings.py" "$SETTINGS" has "claude-$s"; then present=$((present+1)); continue; fi
    code="$(curl -s -m 8 -o /dev/null -w '%{http_code}' -X POST "$origin/seat/$s@$domain/v1/messages/count_tokens" || true)"
    [ "$code" = 000 ] && { todo seats "claude-$s: proxy $origin unreachable, skipped"; continue; }
    chg seats "provider claude-$s ($( [ "$code" = 401 ] && echo enabled || echo 'disabled: not signed in on the proxy yet'))"
    [ $DRY = 1 ] && continue
    mkdir -p "$SEATS_DIR"; local sf="$SEATS_DIR/$s.json"
    printf '{"env":{"ANTHROPIC_BASE_URL":"%s/seat/%s@%s","ANTHROPIC_AUTH_TOKEN":"%s"}}\n' "$origin" "$s" "$domain" "$token" > "$sf"; chmod 600 "$sf"
    [ $added = 0 ] && { local b; b="$(backup "$SETTINGS")"; record file "$SETTINGS" "${b:--}"; }
    py "$HERE/lib/settings.py" "$SETTINGS" add-seat "$s" "$origin/seat/$s@$domain" "$sf" "$([ "$code" = 401 ] && echo true || echo false)"
    record provider "claude-$s" -; added=$((added+1))
  done
  [ $added = 0 ] && ok seats "$present seat provider(s) present (placeholder bearer only; tokens stay on the proxy)"
}
step_hermes() {
  local hb; hb="$(command -v hermes || true)"; [ -n "$hb" ] || hb="$HOME/.local/bin/hermes"
  [ -x "$hb" ] || { ok hermes "hermes not installed on this Mac: nothing to add"; return; }
  local pairs=""; [ "$HERMES" != 0 ] && pairs="hermes:"
  local ul="${HERMES_UNLOCK_PROFILE:-$(cfg_get hermesUnlockProfile)}" uid="${HERMES_UNLOCK_ID:-$(cfg_get hermesUnlockId)}"
  if [ "$HERMES_UNLOCK" != 0 ] && [ -n "$ul" ]; then
    [ -n "$uid" ] || uid="hermes-$ul"
    if [ -d "$HOME/.hermes/profiles/$ul" ]; then pairs="$pairs ${uid}:${ul}"; else ok hermes "profile $ul absent: local model provider stays off"; fi
  fi
  for p in $pairs; do local id="${p%%:*}" prof="${p#*:}"
    if py "$HERE/lib/settings.py" "$SETTINGS" has "$id"; then ok hermes "provider $id present"; continue; fi
    chg hermes "provider $id (acpRegistry: hermes ${prof:+-p $prof }acp --accept-hooks)"
    [ $DRY = 1 ] && continue; local b; b="$(backup "$SETTINGS")"; record file "$SETTINGS" "${b:--}"
    py "$HERE/lib/settings.py" "$SETTINGS" add-hermes "$id" "$hb" "$prof"; record provider "$id" -
  done
}
step_t3tui() {
  local link="$PREFIX/bin/t3tui"
  command -v python3 >/dev/null || todo t3tui "python3 missing: Tab proxy for terminal sessions disabled"
  if [ "$(readlink "$link" 2>/dev/null)" = "$REPO/bin/t3tui" ]; then ok t3tui "$link -> $REPO/bin/t3tui ($(git -C "$REPO" rev-parse --short HEAD 2>/dev/null))"; return; fi
  chg t3tui "symlink $link -> $REPO/bin/t3tui"
  [ $DRY = 1 ] && return; mkdir -p "$PREFIX/bin"; local b=""; [ -e "$link" ] && b="$(backup "$link")"
  ln -sfn "$REPO/bin/t3tui" "$link"; record link "$link" "${b:--}"
}
step_token() {
  local f="$HOME/.config/t3tui/token"
  if [ -s "$f" ] && grep -q 'terminal:operate' "$f.scopes" 2>/dev/null; then ok token "$f (600, scopes orchestration + terminal; never printed)"; return; fi
  chg token "t3tui --setup (scoped T3 token: orchestration + terminal, 365 d, written 0600)"
  [ $DRY = 1 ] && return; [ -s "$f" ] && { mkdir -p "$BK"; cp -p "$f" "$BK/t3tui-token.prev"; chmod 600 "$BK/t3tui-token.prev"; }
  "$REPO/bin/t3tui" --setup >/dev/null && record token "$f" - || fail token "t3tui --setup failed (is the T3 service up?)"
}
step_readonly() {
  local f="$HOME/.config/t3tui/hermes-readonly"
  if [ "$HERMES_READONLY" = 1 ]; then [ -e "$f" ] && ok readonly "Hermès view read-only" || { chg readonly "touch $f (gateway actions go through the jobs plugin when one is configured)"; run mkdir -p "$(dirname "$f")"; run touch "$f"; record file "$f" -; }
  else ok readonly "Hermès view read-write (start/stop with confirm)"; fi
}
step_greeting() {
  local g="$PREFIX/shell/t3-greeting.zsh" s="$PREFIX/bin/t3s" e="$PREFIX/t3s.env" z="$HOME/.zshrc"
  for pair in "$HERE/files/t3-greeting.zsh:$g" "$HERE/files/t3s:$s"; do local src="${pair%%:*}" dst="${pair#*:}"
    if cmp -s "$src" "$dst"; then ok greeting "$(basename "$dst") up to date"; continue; fi
    chg greeting "$([ -e "$dst" ] && echo update || echo install) $dst"
    [ $DRY = 1 ] && continue; mkdir -p "$(dirname "$dst")"; local b=""; [ -e "$dst" ] && b="$(backup "$dst")"; cp "$src" "$dst"; chmod 755 "$dst"; record file "$dst" "${b:--}"
  done
  if [ -f "$e" ]; then ok greeting "$e present"; else
    local dns; dns="$("$TSBIN" status --json 2>/dev/null | py -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))' 2>/dev/null)"
    chg greeting "write $e (T3S_NAME=$NAME, T3S_URL=https://$dns)"
    [ $DRY = 1 ] || { printf '# per-machine settings for t3s\nT3S_NAME="%s"\nT3S_URL="https://%s"\n' "$NAME" "$dns" > "$e"; record file "$e" -; }
  fi
  if grep -q 't3-greeting.zsh' "$z" 2>/dev/null; then ok greeting "~/.zshrc sources t3-greeting.zsh (left as is)"; else
    if [ "${GREETING_SSH_ONLY:-0}" = 1 ]; then
      chg greeting "append SSH-only t3-greeting.zsh source to ~/.zshrc (# t3-install; local terminals keep the existing banner)"
      [ $DRY = 1 ] || { local b; b="$(backup "$z")"
        printf '%s\n' "" "# T3 greeting + t3tui (t3-install) — off: touch ~/.config/t3-greeting/off" "# SSH logins only; local terminals keep their banner.  # t3-install" "if [[ -n \${SSH_CONNECTION:-}\${SSH_TTY:-} ]]; then  # t3-install" "  [ -f \"$g\" ] && source \"$g\"  # t3-install" "else  # t3-install" "  case \":\$PATH:\" in *\":$PREFIX/bin:\"*) ;; *) export PATH=\"$PREFIX/bin:\$PATH\" ;; esac  # t3-install" "fi  # t3-install" >> "$z"
        record lines "$z" "${b:--}"; }
    else
      chg greeting "append 2 lines to ~/.zshrc (source t3-greeting.zsh)"
      [ $DRY = 1 ] || { local b; b="$(backup "$z")"; printf '\n# T3 greeting + t3tui (t3-install) — off: touch ~/.config/t3-greeting/off\n[ -f "%s" ] && source "%s"  # t3-install\n' "$g" "$g" >> "$z"; record lines "$z" "${b:--}"; }
    fi
  fi
}
step_localmenu() {
  local f="$HOME/.config/t3tui/local-on" off="$HOME/.config/t3tui/local-off"
  if [ "$LOCAL_MENU" != 1 ]; then ok localmenu "local Terminal windows keep the existing banner on this profile (menu on SSH only)"; return; fi
  if [ -e "$off" ]; then ok localmenu "$off present: local Terminal menu deliberately disabled (left alone)"; return; fi
  if [ -e "$f" ]; then ok localmenu "local Terminal opens the t3tui menu ($f present; off: rm it or touch $off)"; return; fi
  chg localmenu "touch $f (every new local Terminal opens the t3tui menu; never in agent shells / tmux / T3 shells / windows where a script already typed a command)"
  [ $DRY = 1 ] || { mkdir -p "$(dirname "$f")"; : > "$f"; record file "$f" -; }
}
step_claude_md() {
  local f="$HOME/.claude/CLAUDE.md"
  if [ "$DYNAMIC_WORKFLOW" != 1 ]; then ok claude-md "Dynamic Workflow section not managed on this profile (left untouched)"; return; fi
  if grep -q '^## Dynamic Workflow' "$f" 2>/dev/null; then ok claude-md "Dynamic Workflow section present in $f"; return; fi
  chg claude-md "append the Dynamic Workflow section to $f"
  [ $DRY = 1 ] && return; mkdir -p "$(dirname "$f")"; local b; b="$(backup "$f")"
  { printf '\n<!-- t3-install:dynamic-workflow begin -->\n'; cat "$HERE/files/claude-dynamic-workflow.md"; printf '<!-- t3-install:dynamic-workflow end -->\n'; } >> "$f"; record block "$f" "${b:--}"
}
step_rotation() {
  local f="$HOME/.config/t3tui/rotation.json"
  [ -n "$ROTATION" ] || { ok rotation "no account rotation in this profile"; return; }
  local denied; denied=" $(cfg_get rotationDenyNames) "
  for c in $ROTATION; do local a="${c#*:}"
    case " $ROTATION_ALLOW " in *" $a "*) continue;; esac
    case "$denied" in *" $a "*) fail rotation "profile ROTATION lists $a (denied) without ROTATION_ALLOW"; return;; esac
  done
  local via=ssh; [ "$SEAT_TUNNEL" = 1 ] || via=local
  local host="${TUNNEL_HOST:-}"; [ -n "$host" ] || host="$(cfg_get healthHostDefault)"
  if [ "$via" = ssh ] && [ -z "$host" ]; then fail rotation "TUNNEL_HOST is required when the seat proxy is remote"; return; fi
  local new; new="$(py "$HERE/lib/settings.py" /dev/null rotation-json "$ROTATION" "$LOCAL_ACCOUNT" "$ROTATION_ALLOW" "$via" "$host" "$NAME" "${HEALTH_IDENTITY:-}")"
  if [ -f "$f" ]; then
    if py -c 'import json,sys; a=json.load(open(sys.argv[1])); b=json.loads(sys.argv[2]); sys.exit(0 if a.get("chain")==b["chain"] and a.get("allow",[])==b["allow"] else 1)' "$f" "$new"; then ok rotation "$f: $ROTATION"; return; fi
    todo rotation "$f differs from the profile (edited in t3tui P?). Kept. Profile wants: $ROTATION"; return
  fi
  chg rotation "write $f: $ROTATION"; [ $DRY = 1 ] || { mkdir -p "$(dirname "$f")"; echo "$new" > "$f"; record file "$f" -; }
}
step_rotor() {
  local L="$ROTOR_LABEL" P="$HOME/Library/LaunchAgents/$L.plist"
  [ "$ROTOR" = 1 ] && [ -n "$ROTATION" ] || { ok rotor "rotation service not used by this profile"; return; }
  local tmp; tmp="$(mktemp)"; sed -e "s|__NODE__|$(command -v node)|g" -e "s|__REPO__|$REPO|g" -e "s|__HOME__|$HOME|g" -e "s|__LABEL__|$L|g" "$HERE/files/com.t3tui.rotor.plist" > "$tmp"
  if cmp -s "$tmp" "$P" && launchctl print "gui/$(id -u)/$L" >/dev/null 2>&1; then ok rotor "LaunchAgent $L running (kill switch: touch ~/.config/t3tui/rotor-off)"; rm -f "$tmp"; return; fi
  chg rotor "LaunchAgent $L (t3tui rotor daemon, every 20 s, reads seat-proxy usage read-only)"
  [ $DRY = 1 ] && { rm -f "$tmp"; return; }
  launchctl bootout "gui/$(id -u)/$L" 2>/dev/null; mv "$tmp" "$P"; launchctl bootstrap "gui/$(id -u)" "$P" && record launchagent "$P" -
}
step_mcp() {
  local c="no ~/.claude.json" x="no ~/.codex/config.toml"
  [ -f "$HOME/.claude.json" ] && c="Claude: ~/.claude.json + ~/.claude/settings.json"
  [ -f "$HOME/.codex/config.toml" ] && x="Codex: ~/.codex/config.toml"
  ok mcp "T3 reuses the user's MCP config ($c; $x). Nothing written; see README › MCP"
}
do_pair() {
  [ -n "${PAIR_LABEL:-}" ] || { echo "usage: install.sh pair <device-label>"; exit 2; }
  local S="$HOME/.config/t3tui/secrets" F; umask 077; mkdir -p "$S"; F="$S/$NAME-pair-$PAIR_LABEL.txt"
  "$T3" pair --tailscale --ttl 24h --label "$PAIR_LABEL" </dev/null 2>&1 | sed 's/\x1b\[[0-9;]*m//g' | grep -E '^(Pairing URL|App link|Expires):' > "$F"
  chmod 600 "$F"; echo "pairing link written to $F ($(wc -l < "$F" | tr -d ' ') lines). Open it on the device; never paste it in a chat."
}

# ───────────── uninstall: only what this installer recorded in the manifest ─────────────
do_uninstall() {
  say "Reverting what t3-install added on $NAME (manifest $MANIFEST)$([ $DRY = 1 ] && echo ' — DRY RUN')"
  local keep; keep="$(mktemp)"
  tail -r "$MANIFEST" | while IFS='|' read -r ts kind item bk; do
    [ -n "$kind" ] || continue
    case "$kind" in
      provider) want hermes || want seats || [ -z "$ONLY" ] || { echo "$ts|$kind|$item|$bk" >> "$keep"; continue; }
        chg uninstall "remove provider $item from settings.json"; [ $DRY = 1 ] || { backup "$SETTINGS" >/dev/null; py "$HERE/lib/settings.py" "$SETTINGS" remove "$item"; } ;;
      launchagent) if [ "$item" = "$HOME/Library/LaunchAgents/com.t3tools.t3code.service.plist" ]; then :; fi
        chg uninstall "unload + remove $item"; [ $DRY = 1 ] || { launchctl bootout "gui/$(id -u)/$(basename "$item" .plist)" 2>/dev/null; rm -f "$item"; } ;;
      service) if [ $INC_SERVICE = 1 ]; then chg uninstall "t3 service uninstall"; run "$T3" service uninstall; else todo uninstall "T3 service kept (add --include-service to remove it)"; echo "$ts|$kind|$item|$bk" >> "$keep"; fi ;;
      system) if [ $INC_SYSTEM = 1 ]; then chg uninstall "remove somaxconn LaunchDaemon (sudo)"; run sudo launchctl bootout "system/$SOMAX_LABEL"; run sudo rm -f "/Library/LaunchDaemons/$SOMAX_LABEL.plist"; else todo uninstall "somaxconn LaunchDaemon kept (--include-system)"; echo "$ts|$kind|$item|$bk" >> "$keep"; fi ;;
      tailscale) chg uninstall "tailscale serve reset is NOT automatic (other routes may exist). Manual: tailscale serve --https=443 off"; echo "$ts|$kind|$item|$bk" >> "$keep" ;;
      lines|block) if [ "$bk" != - ] && [ -f "$bk" ]; then chg uninstall "restore $item from $bk"; else chg uninstall "remove t3-install lines from $item"; fi
        [ $DRY = 1 ] || { if [ "$kind" = block ]; then py - "$item" <<'PY'
import re,sys
p=sys.argv[1]; s=open(p).read(); s=re.sub(r"\n?<!-- t3-install:dynamic-workflow begin -->.*?<!-- t3-install:dynamic-workflow end -->\n", "\n", s, flags=re.S); open(p,"w").write(s)
PY
          else grep -v 't3-install' "$item" > "$item.tmp" && mv "$item.tmp" "$item"; fi; } ;;
      file|link|token|dir)
        case "$item" in "$SETTINGS"|"$SVC_ENV") continue;; esac   # provider entries are reverted one by one; service.env keys kept
        if [ "$bk" != - ] && [ -f "$bk" ]; then chg uninstall "restore $item"; run cp -p "$bk" "$item"
        elif [ "$kind" = dir ]; then todo uninstall "clone $item kept (remove by hand if wanted)"; echo "$ts|$kind|$item|$bk" >> "$keep"
        else chg uninstall "remove $item"; run rm -f "$item"; fi ;;
    esac
  done
  [ $DRY = 1 ] || { tail -r "$keep" > "$MANIFEST"; }; rm -f "$keep"
}

# ───────────── main ─────────────
say "t3-install · profile $PROFILE ($NAME) · $(hostname -s) · $(date '+%Y-%m-%d %H:%M %Z')$([ $DRY = 1 ] && echo ' · DRY RUN (nothing is changed)')"
say "log: $LOG"
if [ "$GUARDED" = 1 ] && [ $GUARD_OK = 0 ] && [ $DRY = 0 ]; then
  say "This profile is guarded. Real changes are refused."
  say "Read docs/JOBS.md. Re-run with --allow-guarded, or --dry-run to look."
  exit 3
fi
[ "$CMD" = pair ] && { do_pair; exit 0; }
[ $UNINSTALL = 1 ] && { do_uninstall; say "done: $N_CHG change(s), $N_TODO note(s). Backups: $BK"; exit 0; }
for s in $STEPS; do want "$s" || continue; fn="step_$(echo "$s" | tr '-' '_')"; "$fn"; done
say ""
say "summary: $N_OK ok · $N_CHG $([ $DRY = 1 ] && echo 'would change' || echo changed) · $N_TODO to do · $N_FAIL failed"
[ -d "$BK" ] && say "backups: $BK"
say "kill switches: touch ~/.config/t3tui/off (menu at login) · ~/.config/t3-greeting/off (greeting) · ~/.config/t3tui/rotor-off (rotation) · T3TUI_TABPROXY=0"
[ $N_FAIL = 0 ]
