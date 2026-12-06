#!/usr/bin/env python3
"""seat-health.py: read-only summary of a seat-proxy state directory.

Prints JSON: per account short name -> 5h %, weekly %, reset times, sign-in ok, cooldown.
Reads $CLAUDE_ROLLOVER_DIR/state.json and seats.json (default ~/.config/claude-rollover). Never reads or prints a token.
Run on the machine that holds the proxy, or pipe this file to python3 over ssh.
"""
import json, os, sys, time
from datetime import datetime
D = os.path.expanduser(os.environ.get("CLAUDE_ROLLOVER_DIR") or "~/.config/claude-rollover")
try:
    s = json.load(open(os.path.join(D, "state.json")))
except Exception as e:
    print(json.dumps({"ok": False, "error": "state unreadable: %s" % type(e).__name__})); sys.exit(0)
roles = {}
try:
    reg = json.load(open(os.path.join(D, "seats.json")))
    for r, v in (reg.get("roles") or {}).items():
        if isinstance(v, dict) and v.get("seat"): roles[v["seat"].split("@")[0]] = r
except Exception:
    pass
out = {"ok": True, "updated_at": s.get("updated_at"), "threshold": s.get("threshold", 95), "now": time.time(), "accounts": {}}
for name, a in (s.get("accounts") or {}).items():
    if not isinstance(a, dict): continue
    u = a.get("usage") or {}
    r = []
    for x in a.get("resets") or []:
        try: r.append(datetime.fromisoformat(str(x)).timestamp())
        except Exception: pass
    r = sorted(t for t in r if t > time.time() - 60)
    h5r = next((t for t in r if t <= time.time() + 5 * 3600 + 60), None)
    out["accounts"][name.split("@")[0]] = {
        "email": name,
        "h5": u.get("five_hour", u.get("session")),
        "week": u.get("seven_day", u.get("weekly_all")),
        "util": a.get("util"),
        "reset_h5": h5r,
        "reset_week": (r[-1] if r and r[-1] != h5r else None),
        "token_ok": a.get("token_ok", True),
        "cooldown_until": a.get("cooldown_until", 0) if a.get("cooldown_kind") != "transient" else 0,
        "polled_at": a.get("polled_at"),
        "usage_error": (str(a.get("usage_error"))[:120] if a.get("usage_error") else None),
        "role": roles.get(name.split("@")[0]),
    }
print(json.dumps(out))
