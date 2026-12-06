#!/usr/bin/env python3
"""Fail if tracked files still contain private identifiers.

Prints rule, count and path. Never prints the matched text.
"""
import re
import subprocess
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def _r(text):
    """Patterns are stored reversed so this file is not a copy of the identifiers."""
    return text[::-1]


RULES = [
    ("email-domain", re.compile(re.escape(_r("moc.so-kitnega")))),
    ("org-email", re.compile(re.escape(_r("latipacesabnoom")))),
    ("ssh-alias", re.compile(re.escape(_r("llehs-kga")))),
    ("host", re.compile(re.escape(_r("cbm-oiduts")))),
    ("host", re.compile(re.escape(_r("kga-oiduts")))),
    ("tailnet", re.compile(re.escape(_r("411d46liat")))),
    ("user", re.compile(re.escape(_r("sokitnega")))),
    ("guard-flag", re.compile(re.escape(_r("cbm-oiduts-ma-i")))),
    ("tailscale-ip", re.compile(r"\b100\.\d{1,3}\.\d{1,3}\.\d{1,3}\b")),
    ("person", re.compile(r"\b" + _r("hteraG") + r"\b")),
    ("machine", re.compile(r"\b" + _r("DELO") + r"\b")),
    ("machine", re.compile(r"\b" + _r("CBM") + r"\b")),
    ("private-key", re.compile(r"-----BEGIN (?:OPENSSH |RSA |EC )?PRIVATE KEY-----")),
    ("github-token", re.compile(r"ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}")),
    ("legacy-prefix", re.compile(re.escape(_r("kitnega.")))),
    ("jobs-cmd", re.compile(re.escape(_r("-bm")))),
]


def tracked():
    out = subprocess.check_output(
        ["git", "ls-files", "-z", "-c", "-o", "--exclude-standard"], cwd=ROOT
    )
    return [p.decode() for p in out.split(b"\0") if p]


def main():
    hits = Counter()
    paths = Counter()
    for rel in tracked():
        file = ROOT / rel
        if not file.is_file():
            continue
        try:
            text = file.read_text(errors="replace")
        except OSError:
            continue
        for name, rx in RULES:
            n = len(rx.findall(text))
            if n:
                hits[name] += n
                paths[(name, rel)] += n
    if not hits:
        print("public-tree check: no private identifiers in tracked files")
        return 0
    print("public-tree check failed:")
    for (rule, rel), n in sorted(paths.items()):
        print(f"  {n:4} {rule} {rel}")
    return 1


if __name__ == "__main__":
    sys.exit(main())
