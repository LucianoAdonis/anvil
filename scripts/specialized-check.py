#!/usr/bin/env python3
"""Check data/specialized.json against Hugging Face: every download file must exist with the same
byte size, and each download option's `bytes` must equal the sum of its files.

Usage: python scripts/specialized-check.py [path/to/specialized.json] [--popularity]

It reads the tree of each repo once (https://huggingface.co/api/models/<repo>/tree/main?recursive=true).
Gated repos still list their files without a login. With --popularity it also prints how far each
`hf_downloads_30d` has drifted from the live value (drift is expected; it is not an error).
Exit code 1 when a file is missing or a size differs. See docs/SPECIALIZED.md.
"""
import json
import sys
import urllib.request


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": "anvil-specialized-check"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def tree(repo):
    items = get(f"https://huggingface.co/api/models/{repo}/tree/main?recursive=true")
    return {x["path"]: (x.get("lfs") or {}).get("size", x.get("size")) for x in items if x.get("type") == "file"}


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    path = args[0] if args else "data/specialized.json"
    data = json.load(open(path, encoding="utf-8"))
    cache, bad, checked = {}, 0, 0
    for m in data["models"]:
        for d in m["downloads"]:
            repo = d["repo"]
            if repo not in cache:
                try:
                    cache[repo] = tree(repo)
                except Exception as e:  # network or 404
                    cache[repo] = e
            files = cache[repo]
            if isinstance(files, Exception):
                print(f"{m['id']}: cannot read {repo}: {files}")
                bad += 1
                continue
            if d["bytes"] != sum(f["bytes"] for f in d["files"]):
                print(f"{m['id']} [{d['label']}]: bytes {d['bytes']} is not the sum of its files")
                bad += 1
            for f in d["files"]:
                checked += 1
                size = files.get(f["path"])
                if size is None:
                    print(f"{m['id']}: {repo}/{f['path']} is missing")
                    bad += 1
                elif size != f["bytes"]:
                    print(f"{m['id']}: {repo}/{f['path']} is {size} bytes, dataset says {f['bytes']}")
                    bad += 1
        if "--popularity" in sys.argv:
            src = m["popularity"]["source_url"].replace("https://huggingface.co/", "")
            try:
                live = get(f"https://huggingface.co/api/models/{src}?expand[]=downloads").get("downloads")
                print(f"{m['id']}: dataset {m['popularity']['hf_downloads_30d']}, live {live}")
            except Exception as e:
                print(f"{m['id']}: cannot read popularity from {src}: {e}")
    print(f"{len(data['models'])} models, {checked} files in {len(cache)} repos, {bad} problems")
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
