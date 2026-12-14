#!/usr/bin/env python3
"""Convert a Sherlock JSON result into OpsHub OSINT import findings.

Sherlock reports whether a username exists on a site. It does not prove that
the account belongs to any particular person, so every imported finding keeps
the site's own profile URL and its HTTP status, and the reliability rule in
OpsHub ranks a self-declared profile as low.

Usage:
  python3 sherlock_to_osint.py --input /tmp/sherlock/alice.json --username alice \
      --output /tmp/osint-import.json
"""
import argparse
import json
import sys


def convert(data, username):
    findings = []
    for site, record in sorted((data or {}).items()):
        if not isinstance(record, dict):
            continue
        status = record.get("status") or {}
        label = str(status.get("status") or "")
        url = str(record.get("url_user") or "")
        if not url.startswith("http"):
            continue
        found = label.lower() == "claimed"
        findings.append({
            "label": site,
            "url": url,
            "detail": "Sherlock: %s (HTTP %s)" % (label or "unknown", record.get("http_status", "?")),
            "found": found,
        })
    return {
        "type": "username",
        "target": username,
        "tool": "sherlock",
        "findings": findings,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description="Convert Sherlock JSON to an OpsHub OSINT import.")
    parser.add_argument("--input", required=True)
    parser.add_argument("--username", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args(argv)
    with open(args.input) as handle:
        data = json.load(handle)
    payload = convert(data, args.username)
    with open(args.output, "w") as handle:
        json.dump(payload, handle, indent=1)
    print(json.dumps({"findings": len(payload["findings"]),
                      "claimed": sum(1 for f in payload["findings"] if f["found"])}))
    return 0 if payload["findings"] else 1


if __name__ == "__main__":
    sys.exit(main())
