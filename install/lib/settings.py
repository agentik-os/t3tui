#!/usr/bin/env python3
"""Small, atomic edits of T3's settings.json providerInstances (no secrets involved).
  settings.py FILE has ID
  settings.py FILE add-hermes ID HERMES_BIN [PROFILE]
  settings.py FILE add-seat SEAT URL SEATFILE true|false
  settings.py FILE remove ID
  settings.py FILE rotation-json CHAIN LOCAL ALLOW HEALTH_VIA HEALTH_HOST MACHINE   (prints rotation.json)
"""
import json, os, sys
f, cmd, *a = sys.argv[1:]
def load():
    try: return json.load(open(f))
    except FileNotFoundError: return {}
def save(d):
    t = f + ".tmp%d" % os.getpid(); json.dump(d, open(t, "w"), indent=2); os.replace(t, f)
if cmd == "has":
    sys.exit(0 if a[0] in load().get("providerInstances", {}) else 1)
elif cmd == "add-hermes":
    i, hb = a[0], a[1]; prof = a[2] if len(a) > 2 and a[2] else None
    d = load(); pi = d.setdefault("providerInstances", {})
    if i in pi: sys.exit(0)
    pi[i] = {"driver": "acpRegistry", "displayName": ("Hermes" if not prof else "Hermès " + prof), "enabled": True,
             "config": {"source": "local", "agentId": "hermes", "commandPath": hb, "commandArgs": (["-p", prof] if prof else []) + ["acp", "--accept-hooks"]}}
    save(d)
elif cmd == "add-seat":
    seat, url, sfile, en = a; d = load(); pi = d.setdefault("providerInstances", {}); k = "claude-" + seat
    if k in pi: sys.exit(0)
    pi[k] = {"driver": "claudeAgent", "displayName": "Claude " + seat + ("" if en == "true" else " (not signed in on the proxy yet)"),
             "environment": [{"name": "ANTHROPIC_BASE_URL", "value": url, "sensitive": False},
                             {"name": "ANTHROPIC_AUTH_TOKEN", "value": "claude-rollover", "sensitive": False}],
             "enabled": en == "true", "config": {"launchArgs": "--settings " + sfile}}
    save(d)
elif cmd == "remove":
    d = load()
    if d.get("providerInstances", {}).pop(a[0], None) is not None: save(d)
elif cmd == "rotation-json":
    chain, local, allow, via, host, machine = a[:6]; ident = a[6] if len(a) > 6 else ""
    out = {"enabled": True, "machine": machine,
           "chain": [{"provider": c.split(":")[0], "account": c.split(":")[1]} for c in chain.split() if ":" in c],
           "localAccount": local or None, "allow": allow.split(), "adoptOthers": True, "resend": True, "proactiveHours": 6,
           "health": dict({"via": via, "host": host}, **({"identity": ident} if ident else {}))}
    print(json.dumps(out, indent=2))
