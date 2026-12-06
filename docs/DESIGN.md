# Design

t3tui is a terminal session menu for a machine that already runs T3 Code. New threads are created through T3’s CLI and WebSocket RPC, so they also show up in T3’s web UI and on a paired phone. Quitting the menu does not stop them.

The menu is one Node program (Node 22+, no runtime dependencies) plus a small Python PTY helper for Tab. It reads T3’s SQLite database read-only for the list, and it writes only through T3’s API with a token limited to `orchestration:read`, `orchestration:operate`, `terminal:read` and `terminal:operate`.

Two families share the list:

1. T3 threads, including a plain shell held by T3 (“Terminal T3”).
2. Native terminals outside T3: Claude background sessions, and a Hermes or Codex process that already has a TTY.

Tab returns to the menu. Esc and Shift+Tab are passed through to the agent. A double Tab within `T3TUI_TAB_MS` (default 350 ms) sends a real Tab.

Machine-specific hosts, accounts and job commands are not in the program. They live in `~/.config/t3tui/local.json` and in a profile env file. See `config/local.example.json` and `install/profiles/example.env`.
