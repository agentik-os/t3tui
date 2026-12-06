# Security

t3tui stores a T3 API token in `~/.config/t3tui/token` (mode 0600). The setup command asks T3 for `orchestration:read`, `orchestration:operate`, `terminal:read` and `terminal:operate`. The token is never printed.

Seat-proxy bearer values, if you configure them, are written only into mode-0600 seat files. The settings screen refuses keys whose names look like secrets and does not display provider environment variables.

Report a vulnerability privately to the maintainers of the repository you cloned. Do not open a public issue that includes a token, a hostname from your local config, or the contents of `settings.json`.

If you are looking at the original private history, do not publish that repository. Follow `docs/PUBLISHING.md` and start from a squashed snapshot. The private history is not a place to copy configuration from into a public commit.
