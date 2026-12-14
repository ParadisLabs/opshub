#!/usr/bin/env python3
"""Convert a Sherlock CSV result into OpsHub OSINT import findings.

Sherlock 0.16.x writes CSV with --csv; its --json flag loads a site list, not
results. Sherlock reports whether a username exists on a site. It does not
prove that the account belongs to any particular person, so every imported
finding keeps the site's own profile URL and HTTP status, and the reliability
rule in OpsHub ranks a self-declared profile as low.

Usage:
  python3 sherlock_to_osint.py --input /tmp/sherlock/alice.csv --username alice \
      --output /tmp/osint-import.json
"""
import argparse
import csv
import json
import sys


def convert_rows(rows, username):
    findings = []
    for row in rows:
        site = str(row.get("name") or "").strip()
        url = str(row.get("url_user") or "").strip()
        exists = str(row.get("exists") or "").strip()
        if not url.startswith("http") or not site:
            continue
        findings.append({
            "label": site,
            "url": url,
            "detail": "Sherlock: %s (HTTP %s)" % (exists or "unknown", row.get("http_status") or "?"),
            "found": exists.lower() == "claimed",
        })
    findings.sort(key=lambda f: f["label"].lower())
    return {"type": "username", "target": username, "tool": "sherlock", "findings": findings}


def convert_csv(path, username):
    with open(path, newline="", encoding="utf-8") as handle:
        return convert_rows(list(csv.DictReader(handle)), username)


def convert_json(path, username):
    """Accept a JSON mapping of site -> record (older Sherlock or a fixture)."""
    with open(path) as handle:
        data = json.load(handle)
    rows = []
    for site, record in (data or {}).items():
        if not isinstance(record, dict):
            continue
        status = record.get("status") or {}
        rows.append({
            "name": site,
            "url_user": record.get("url_user") or "",
            "exists": status.get("status") or "",
            "http_status": record.get("http_status") or "?",
        })
    return convert_rows(rows, username)


def main(argv=None):
    parser = argparse.ArgumentParser(description="Convert Sherlock results to an OpsHub OSINT import.")
    parser.add_argument("--input", required=True)
    parser.add_argument("--username", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args(argv)
    if args.input.lower().endswith(".csv"):
        payload = convert_csv(args.input, args.username)
    else:
        payload = convert_json(args.input, args.username)
    with open(args.output, "w") as handle:
        json.dump(payload, handle, indent=1)
    print(json.dumps({"findings": len(payload["findings"]),
                      "claimed": sum(1 for f in payload["findings"] if f["found"])}))
    return 0 if payload["findings"] else 1


if __name__ == "__main__":
    sys.exit(main())
