# t3-greeting.zsh — T3 login greeting. Sourced from ~/.zshrc only (never .zshenv).
# Shows: this Mac's T3 link + the latest threads, or opens the t3tui menu (see below).
# Skipped for: non-interactive shells (scp, rsync, ssh host cmd), no tty, tmux/rmux, agent shells.
# Switch off: touch ~/.config/t3-greeting/off   ·   one shell: T3_GREETING=0
_t3_install_prefix() {
  if [[ -n ${T3TUI_PREFIX:-} && -d ${T3TUI_PREFIX} ]]; then print -r -- ${T3TUI_PREFIX}; return 0; fi
  local here=${(%):-%x}
  if [[ -n $here && ${here:h:t} == shell ]]; then print -r -- ${here:h:h}; return 0; fi
  print -r -- ${XDG_DATA_HOME:-$HOME/.local/share}/t3tui
}
_t3_prefix=$(_t3_install_prefix)
for _t3_bin in "$_t3_prefix/bin" "$HOME/.local/share/t3tui/bin" "$HOME/.local/bin"; do
  [[ -d $_t3_bin ]] || continue
  case ":$PATH:" in *":$_t3_bin:"*) ;; *) export PATH="$_t3_bin:$PATH" ;; esac
done
unset _t3_bin
[[ -o interactive && -t 0 && -t 1 ]] || return 0
[[ ${TERM:-dumb} != dumb ]] || return 0
[[ ${T3_GREETING:-1} != 0 && ! -e $HOME/.config/t3-greeting/off ]] || return 0
[[ -z ${TMUX:-}${RMUX:-}${AGENTIK_RMUX:-}${CLAUDECODE:-}${CURSOR_AGENT:-}${T3CODE_THREAD_ID:-}${T3_GREETED:-} ]] || return 0
# any CODEX_* / HERMES_* / T3_ACP_* variable means an agent session
[[ -z ${(M)${(k)parameters}:#(CODEX_*|HERMES_*|T3_ACP_*)} ]] || return 0
export T3_GREETED=1
# t3tui : menu des sessions T3, ouvert automatiquement
#   · en SSH / Termius ;
#   · en Terminal LOCAL quand ~/.config/t3tui/local-on existe (l'installeur le crée si LOCAL_MENU=1).
#     Jamais dans : shells d'agents (garde-fous ci-dessus), tmux/rmux, VS Code / Cursor,
#     les shells tenus par T3 (TERM_PROGRAM=t3code), ni quand une commande est DÉJÀ tapée dans le terminal
#     (osascript « do script », scripts d'agents) : on laisse alors le shell tranquille.
#   Couper en local : rm ~/.config/t3tui/local-on   ·   tout couper : touch ~/.config/t3tui/off
#   Fenêtre ouverte par un script : touch ~/.config/t3tui/skip-once (60 s, consommé) avant d'ouvrir le Terminal
#   Une seule fois : T3TUI=0   ·   revenir au menu : t3tui   ·   q q = quitter vers un shell normal
_t3tui_local_ok() {
  [[ -e $HOME/.config/t3tui/local-on && ! -e $HOME/.config/t3tui/local-off ]] || return 1
  [[ ${TERM_PROGRAM:-} != (t3code|vscode|tmux|zed) ]] || return 1
  [[ -z ${INSIDE_EMACS:-}${VSCODE_INJECTION:-}${T3TUI_RUNNING:-} ]] || return 1
  # marqueur « fenêtre d'automatisation » : touch ~/.config/t3tui/skip-once juste avant d'ouvrir un Terminal (valable 60 s, consommé)
  setopt localoptions extendedglob
  local _sk=($HOME/.config/t3tui/skip-once(#qN.ms-60))
  if (( $#_sk )); then command rm -f $HOME/.config/t3tui/skip-once; return 1; fi
  # une ligne complète déjà en attente sur le tty = un script a tapé une commande dans cette fenêtre
  if zmodload zsh/zselect 2>/dev/null; then zselect -t 30 -r 0 2>/dev/null && return 1; fi
  return 0
}
_t3tui_bin() { local c p; p=$(_t3_install_prefix); for c in "$p/bin/t3tui" "$HOME/.local/share/t3tui/bin/t3tui" "$HOME/.local/bin/t3tui"; do [[ -x $c ]] && print -r -- $c && return; done; whence -p t3tui 2>/dev/null; }
_t3s_bin() { local c p; p=$(_t3_install_prefix); for c in "$p/bin/t3s" "$HOME/.local/share/t3tui/bin/t3s" "$HOME/.local/bin/t3s"; do [[ -x $c ]] && print -r -- $c && return; done; whence -p t3s 2>/dev/null; }
if [[ ${T3TUI:-1} != 0 && ! -e $HOME/.config/t3tui/off && -n $(_t3tui_bin) ]]; then
  _t3tui_mode=
  if [[ -n ${SSH_CONNECTION:-}${SSH_TTY:-} ]]; then _t3tui_mode=ssh
  elif _t3tui_local_ok; then _t3tui_mode=local; fi
  if [[ -n $_t3tui_mode ]]; then
    _bin="$(_t3tui_bin)"; _s="$(_t3s_bin)"
    if [[ $_t3tui_mode == local ]]; then T3TUI_AUTO=1 "$_bin"; else "$_bin"; fi || { [[ -n $_s ]] && "$_s" --greeting 2>/dev/null; }
    unset _bin _s
    unset _t3tui_mode; unfunction _t3tui_local_ok 2>/dev/null
    return 0
  fi
  unset _t3tui_mode
fi
unfunction _t3tui_local_ok 2>/dev/null
# no-banner: machines that already print their own banner never get a second one from this hook
[[ -e $HOME/.config/t3tui/no-banner ]] && return 0
_s="$(_t3s_bin)"; [[ -n $_s ]] && "$_s" --greeting 2>/dev/null; unset _s
[[ -n $(_t3tui_bin) ]] && print -P "%F{8} t3tui : menu des sessions (nouvelle Claude / Codex / Hermès, renommer, archiver…)%f\n"
return 0
