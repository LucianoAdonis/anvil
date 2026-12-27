#!/usr/bin/env python3
"""Check data/companions.json against Hugging Face: every GGUF file must exist with the same size.

Usage: python scripts/companions-check.py [path/to/companions.json]

Exit code 1 when a repo cannot be read, a file is missing or a size differs. See docs/COMPANIONS.md.
"""
import json
import sys
import urllib.request


def tree(repo):
    url = f"https://huggingface.co/api/models/{repo}/tree/main?recursive=true"
    req = urllib.request.Request(url, headers={"User-Agent": "anvil-companions-check"})
    with urllib.request.urlopen(req, timeout=60) as r:
        items = json.load(r)
    return {x["path"]: (x.get("lfs") or {}).get("size", x.get("size")) for x in items if x.get("type") == "file"}


def main():
    path = sys.argv[1] if len(sys.argv) > 1 else "data/companions.json"
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    bad = checked = 0
    for m in data["models"]:
        repo = m["gguf"]["repo"]
        try:
            files = tree(repo)
        except Exception as e:  # network or 404
            print(f"{m['id']}: cannot read {repo}: {e}")
            bad += 1
            continue
        for q in m["gguf"]["quants"]:
            checked += 1
            if files.get(q["path"]) != q["bytes"]:
                print(f"{m['id']} {q['label']}: listed {q['bytes']}, found {files.get(q['path'])}")
                bad += 1
    print(f"{checked} files checked, {bad} problems")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
