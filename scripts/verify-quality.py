"""Check the answers in Anvil's quality suite by computing them.

    python scripts/verify-quality.py

- arithmetic: evaluates each question's `verify.python` expression and compares it with the
  expected number;
- code: runs each program with this Python and compares its printed output with the expected
  answer;
- json: checks that the reference answer parses and equals `expect`;
- every question has a `reference` answer; the Rust tests check it passes the scorer.

Exits 1 on the first mismatch list. Needs no model and no network.
"""
import contextlib
import io
import json
import pathlib
import sys

PATH = pathlib.Path(__file__).resolve().parent.parent / "crates/anvil-core/src/bench/quality_questions.json"


def main() -> int:
    doc = json.loads(PATH.read_text(encoding="utf-8"))
    problems = []
    for q in doc["questions"]:
        check, verify = q["check"], q.get("verify", {})
        if "python" in verify:
            got = eval(verify["python"], {"__builtins__": {"sum": sum, "range": range, "round": round}})
            if abs(float(got) - float(check["value"])) > 1e-9:
                problems.append(f"{q['id']}: computed {got}, expected {check['value']}")
        if "code" in verify:
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                exec(verify["code"], {})
            got = buf.getvalue().rstrip("\n")
            if got != check["value"]:
                problems.append(f"{q['id']}: program printed {got!r}, expected {check['value']!r}")
        if check["kind"] == "json" and json.loads(q["reference"]) != check["expect"]:
            problems.append(f"{q['id']}: reference does not equal expect")
    ids = [q["id"] for q in doc["questions"]]
    if len(ids) != len(set(ids)):
        problems.append("duplicate ids")
    for p in problems:
        print(p)
    print(f"{len(doc['questions'])} questions, {len(problems)} problems")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
