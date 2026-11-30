#!/usr/bin/env python3
"""Check data/models.json against Hugging Face: every GGUF file must still exist with the same size.

Usage: python scripts/hub-check.py [path/to/models.json]

It reads the tree of each repo once (https://huggingface.co/api/models/<repo>/tree/main?recursive=true)
and prints every file that is missing or whose byte size changed. Exit code 1 when anything is off.
Scores are not checked here: Artificial Analysis has no public unauthenticated API, so rescore by
hand from the model pages and update `as_of` (see docs/MODEL-HUB.md).
"""
import json
import sys
import urllib.request


def tree(repo):
    url = f"https://huggingface.co/api/models/{repo}/tree/main?recursive=true"
    req = urllib.request.Request(url, headers={"User-Agent": "anvil-hub-check"})
    with urllib.request.urlopen(req, timeout=60) as r:
        items = json.load(r)
    return {x["path"]: (x.get("lfs") or {}).get("size", x.get("size")) for x in items if x.get("type") == "file"}


def main():
    path = sys.argv[1] if len(sys.argv) > 1 else "data/models.json"
    data = json.load(open(path, encoding="utf-8"))
    bad = 0
    for m in data["models"]:
        repo = m["gguf"]["repo"]
        try:
            files = tree(repo)
        except Exception as e:  # network or 404
            print(f"{m['id']}: cannot read {repo}: {e}")
            bad += 1
            continue
        wanted = [f for q in m["gguf"]["quants"] for f in q["files"]]
        if m["gguf"].get("mmproj"):
            wanted.append(m["gguf"]["mmproj"])
        for f in wanted:
            size = files.get(f["path"])
            if size is None:
                print(f"{m['id']}: missing {repo}/{f['path']}")
                bad += 1
            elif size != f["bytes"]:
                print(f"{m['id']}: {f['path']} is {size} bytes, dataset says {f['bytes']}")
                bad += 1
    print(f"checked {len(data['models'])} models, {bad} problem(s)")
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
