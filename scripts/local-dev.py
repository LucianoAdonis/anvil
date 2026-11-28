#!/usr/bin/env python3
"""Hand one small, test-checked coding task to a local model and loop until the check passes.

The model never runs commands. This script gives it the spec and the current files, writes the
files it returns (only the ones the task allows), runs the done-check, and sends the failure
output back, up to --max-rounds times. The exit code of the done-check is the verdict.

Test blocks are protected: for a Rust file, everything from the first `#[cfg(test)]` line to the
end of the file is restored from the original after each write, so the model cannot weaken tests.
Test files listed in `protect` are never written.

Task file (JSON):
{
  "goal": "one paragraph",
  "edit": ["crates/anvil-core/src/library/gguf.rs"],
  "context": ["crates/anvil-core/src/library/mod.rs"],
  "protect": ["src/pages/Engines.test.tsx"],
  "check": "cargo test -p anvil-core library::gguf",
  "notes": "optional extra constraints"
}

Usage:
  python scripts/local-dev.py tasks/gguf.json [--base-url http://127.0.0.1:1234/v1] [--model ID]
Writes a log to .local-dev/<task>.log. Standard library only.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

SYSTEM = """You are a senior engineer implementing one small task in an existing repository.
Rules:
- Return the COMPLETE new content of every file you change, each as:
### FILE: <relative/path>
```<lang>
<entire file content>
```
- Only return files from the allowed list. Never return a file you did not change.
- Keep every public signature, struct and doc comment exactly as given unless told otherwise.
- Do not modify, remove or weaken tests. Replace every `todo!(...)` you are asked to implement.
- No new dependencies unless the task allows them. No placeholder code, no TODOs left.
- Be concise: no explanation outside the file blocks except one short line at the end."""

FILE_RE = re.compile(r"###\s*FILE:\s*(\S+)\s*\n```[a-zA-Z0-9_+-]*\n(.*?)\n```", re.S)


def chat(base_url: str, model: str, messages: list, max_tokens: int, think: bool = False, timeout: int = 1800) -> tuple[str, dict]:
    # Thinking off is several times faster; it is switched on only after two failed rounds.
    body = {
        "model": model,
        "messages": messages,
        "max_tokens": max_tokens,
        "temperature": 0.6 if think else 0.2,
        "chat_template_kwargs": {"enable_thinking": think},
    }
    if not think:
        body["reasoning_effort"] = "none"
    req = urllib.request.Request(
        base_url.rstrip("/") + "/chat/completions",
        json.dumps(body).encode(),
        {"Content-Type": "application/json", "Authorization": "Bearer local"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as r:
        data = json.load(r)
    return data["choices"][0]["message"].get("content") or "", data.get("usage") or {}


def split_tests(text: str) -> tuple[str, str]:
    """(code, tests) for a Rust file; tests start at the first line that is exactly #[cfg(test)]."""
    m = re.search(r"(?m)^#\[cfg\(test\)\]\s*$", text)
    return (text[: m.start()], text[m.start():]) if m else (text, "")


def run_check(cmd: str, cwd: Path, timeout: int) -> tuple[int, str]:
    try:
        p = subprocess.run(cmd, cwd=cwd, shell=True, capture_output=True, text=True, timeout=timeout,
                           encoding="utf-8", errors="replace")
        return p.returncode, (p.stdout + "\n" + p.stderr)
    except subprocess.TimeoutExpired as e:
        return 124, f"timed out after {timeout}s\n{e.stdout or ''}{e.stderr or ''}"


def tail(text: str, lines: int = 40) -> str:
    """Whole compiler error blocks (with their source snippets) and failing-test blocks first,
    then the end of the output (test summary). Warnings are dropped."""
    blocks, cur = [], []
    for row in text.splitlines():
        if not row.strip():
            if cur:
                blocks.append(cur)
            cur = []
        else:
            cur.append(row)
    if cur:
        blocks.append(cur)
    keep = [b for b in blocks if b[0].lstrip().startswith(("error", "thread", "---- ", "FAIL", "×", "AssertionError"))
            or any(k in "\n".join(b) for k in ("panicked", "assertion", "Expected", "Received", "TestingLibraryElementError"))]
    head = "\n\n".join("\n".join(b[:40]) for b in keep[:12])
    rows = [r for r in text.splitlines() if r.strip() and "Compiling " not in r and not r.startswith("warning")]
    return (head[:14000] + "\n...\n" + "\n".join(rows[-lines:]))[-16000:]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("task")
    ap.add_argument("--base-url", default=os.environ.get("LOCAL_DEV_URL", "http://127.0.0.1:1235/v1"))
    ap.add_argument("--model", default=os.environ.get("LOCAL_DEV_MODEL", "local-coder-mtp"))
    ap.add_argument("--max-rounds", type=int, default=5)
    ap.add_argument("--max-tokens", type=int, default=24000)
    ap.add_argument("--check-timeout", type=int, default=900)
    args = ap.parse_args()

    root = Path(__file__).resolve().parent.parent
    task = json.loads(Path(args.task).read_text(encoding="utf-8"))
    name = Path(args.task).stem
    logdir = root / ".local-dev"
    logdir.mkdir(exist_ok=True)
    log = (logdir / f"{name}.log").open("w", encoding="utf-8")

    def say(msg: str) -> None:
        line = f"[{time.strftime('%H:%M:%S')}] {msg}"
        print(line, flush=True)
        log.write(line + "\n")
        log.flush()

    edit = [p.replace("\\", "/") for p in task["edit"]]
    protect = set(p.replace("\\", "/") for p in task.get("protect", []))
    originals = {p: (root / p).read_text(encoding="utf-8") if (root / p).exists() else "" for p in edit}

    def file_block(p: str) -> str:
        text = (root / p).read_text(encoding="utf-8") if (root / p).exists() else "(new file)"
        return f"### {p}\n```\n{text}\n```\n"

    parts = [f"TASK: {task['goal']}\n"]
    if task.get("notes"):
        parts.append(f"CONSTRAINTS: {task['notes']}\n")
    parts.append(f"FILES YOU MAY CHANGE: {', '.join(edit)}\n")
    parts.append(f"DONE WHEN this command exits 0: `{task['check']}`\n")
    parts.append("\nCURRENT FILES TO EDIT:\n" + "".join(file_block(p) for p in edit))
    if task.get("context") or protect:
        parts.append("\nREAD-ONLY CONTEXT:\n" + "".join(file_block(p) for p in list(task.get("context", [])) + sorted(protect)))
    messages = [{"role": "system", "content": SYSTEM}, {"role": "user", "content": "".join(parts)}]

    started = time.time()
    for round_no in range(1, args.max_rounds + 1):
        t = time.time()
        reply, usage = chat(args.base_url, args.model, messages, args.max_tokens, think=round_no >= 3)
        say(f"round {round_no}: model replied in {time.time() - t:.0f}s, usage={usage}")
        log.write(reply + "\n")
        blocks = FILE_RE.findall(reply)
        written = []
        for path, content in blocks:
            path = path.strip().strip("`").replace("\\", "/")
            if path not in edit or path in protect:
                say(f"  ignored file outside the allow list: {path}")
                continue
            if path.endswith(".rs"):
                orig_code, orig_tests = split_tests(originals[path])
                new_code, _ = split_tests(content + "\n")
                if orig_tests:
                    content = new_code.rstrip() + "\n\n" + orig_tests
            (root / path).write_text(content.rstrip() + "\n", encoding="utf-8")
            written.append(path)
        if not written:
            say("  no usable file blocks in the reply")
            messages += [{"role": "assistant", "content": reply},
                         {"role": "user", "content": "Your reply had no file blocks I could use. Return the complete files in the exact `### FILE: path` format."}]
            continue
        say(f"  wrote {', '.join(written)}; running check")
        code, out = run_check(task["check"], root, args.check_timeout)
        log.write(out + "\n")
        if code == 0:
            say(f"PASS in round {round_no} ({time.time() - started:.0f}s total)")
            print(json.dumps({"ok": True, "task": name, "rounds": round_no, "seconds": round(time.time() - started)}))
            return 0
        say(f"  check failed (exit {code})")
        messages += [{"role": "assistant", "content": reply},
                     {"role": "user", "content": f"The check `{task['check']}` failed (exit {code}). Output:\n```\n{tail(out)}\n```\nFix the code, not the tests. Return the complete corrected files."}]
    say(f"FAIL after {args.max_rounds} rounds; restoring the original files")
    failed_dir = logdir / f"{name}.failed"
    failed_dir.mkdir(exist_ok=True)
    for p, text in originals.items():
        if (root / p).exists():
            (failed_dir / Path(p).name).write_text((root / p).read_text(encoding="utf-8"), encoding="utf-8")
        (root / p).write_text(text, encoding="utf-8")
    print(json.dumps({"ok": False, "task": name, "rounds": args.max_rounds, "seconds": round(time.time() - started)}))
    return 1


if __name__ == "__main__":
    sys.exit(main())
