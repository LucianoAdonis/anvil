#!/usr/bin/env python3
"""Capture every page of Anvil in light and dark, using the browser preview (sample data).

Usage:
  pnpm build
  python scripts/screenshots.py [--out docs/screenshots] [--port 4173] [--scale 2]
  python scripts/screenshots.py --only engines chat --width 900 --suffix narrow --themes light
  python scripts/screenshots.py --only hardware --query "?mac" --suffix mac

Starts `vite preview`, opens each page from the sidebar with Playwright (Microsoft Edge
channel on Windows, bundled Chromium elsewhere), and writes <page>-<theme>.png. The preview
answers every command from src/test/fixtures.ts, so no engine or Tauri runtime is needed.
"""
from __future__ import annotations

import argparse
import re
import shutil
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

PAGES = [
    ("home", "Home"),
    ("dashboard", "Dashboard"),
    ("chat", "Chat"),
    ("engines", "Engines"),
    ("models", "Models"),
    ("discover", "Discover"),
    ("builds", "What runs on my PC"),
    ("profiles", "Profiles"),
    ("benchmarks", "Benchmarks"),
    ("community", "Community"),
    ("simulator", "Speed simulator"),
    ("integrations", "Integrations"),
    ("hardware", "Hardware"),
    ("glossary", "Glossary"),
    ("settings", "Settings"),
    ("optimize", "Optimize"),
    ("tools", "Tools"),
]


# Screens behind a click: (file id, page id, sidebar label, buttons to press in order). Captured
# when their page id is selected (or with no --only). A step that cannot be found is skipped
# with a note instead of failing the run.
EXTRAS = [
    ("engines-models", "engines", "Engines", [r"^Show LM Studio models$"]),
    # MLX-LM screens exist only with --query "?mac" (docs/MLX.md); elsewhere the step is skipped.
    ("engines-mlx", "engines", "Engines", [r"^Show MLX-LM models$"]),
    ("discover-mlx", "discover", "Discover", [r"^MLX \(Mac\)$"]),
    ("dashboard-customize", "dashboard", "Dashboard", [r"^Customize$"]),
    ("models-run", "models", "Models", [r"^Run "]),
    ("tools-test", "tools", "Tools", [r"^Test$", r"^Start and list tools$"]),
    ("chat-conversation", "chat", "Chat", [r"^KV cache: f16 or q8_0\?"]),
    ("chat-avatars", "chat", "Chat", [r"^Folders and memories$", r"^Avatars"]),
    # A new chat from the story preset with its settings open (Setup, Reading and replies), then
    # the preset manager. The settings panel stays open, so chat-presets does not press it again.
    ("chat-setup", "chat", "Chat", [r"^New chat$", r"^Roleplay and story$", r"^Chat settings$"]),
    ("chat-presets", "chat", "Chat", [r"^Manage presets$"]),
    # Last for Chat: focus mode is remembered and hides the buttons the steps above press.
    # chat-setup left the settings open, which moves the chat list behind the Chats button at
    # this width: close them first.
    ("chat-focus", "chat", "Chat", [r"^Chat settings$", r"^KV cache: f16 or q8_0\?", r"^Focus$"]),
    ("benchmarks-export", "benchmarks", "Benchmarks", [r"^Export all"]),
    ("benchmarks-start", "benchmarks", "Benchmarks", [r"^Load a model$"]),
    ("simulator-quality", "simulator", "Speed simulator", [r"^Quality by quant$"]),
    # Playwright cannot take a "/" inside a name regex, so "tok.s" stands for "tok/s".
    ("simulator-feel", "simulator", "Speed simulator", [r"^What does tok.s feel like", r"^Play at "]),
]


def wait_for(url: str, seconds: float = 30) -> None:
    end = time.time() + seconds
    while time.time() < end:
        try:
            urllib.request.urlopen(url, timeout=2)
            return
        except Exception:
            time.sleep(0.3)
    raise SystemExit(f"preview server did not start at {url}")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="docs/screenshots")
    ap.add_argument("--port", type=int, default=4173)
    ap.add_argument("--scale", type=float, default=2)
    ap.add_argument("--only", nargs="*", help="page ids to capture")
    ap.add_argument("--width", type=int, default=1280, help="window width in CSS pixels")
    ap.add_argument("--suffix", default="", help="added to file names, e.g. narrow gives engines-narrow-light.png")
    ap.add_argument("--themes", nargs="*", default=["light", "dark"])
    ap.add_argument("--query", default="", help="added to the preview address, e.g. ?mac shows the macOS GPU limit card")
    args = ap.parse_args()

    root = Path(__file__).resolve().parent.parent
    out = root / args.out
    out.mkdir(parents=True, exist_ok=True)
    pnpm = shutil.which("pnpm") or "pnpm"
    server = subprocess.Popen(
        [pnpm, "exec", "vite", "preview", "--port", str(args.port), "--strictPort"],
        cwd=root,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        shell=sys.platform == "win32",
    )
    url = f"http://localhost:{args.port}/"
    try:
        wait_for(url)
        from playwright.sync_api import sync_playwright

        with sync_playwright() as p:
            launch = {"channel": "msedge"} if sys.platform == "win32" else {}
            browser = p.chromium.launch(**launch)
            tag = f"-{args.suffix}" if args.suffix else ""
            for theme in args.themes:
                ctx = browser.new_context(viewport={"width": args.width, "height": 800}, device_scale_factor=args.scale, color_scheme=theme)
                page = ctx.new_page()
                page.goto(url + args.query)
                page.wait_for_timeout(1500)
                more = page.get_by_role("navigation").get_by_role("button", name="More", exact=True)
                if more.is_visible() and more.get_attribute("aria-expanded") == "false":
                    more.click()
                for pid, label in PAGES:
                    if args.only and pid not in args.only:
                        continue
                    page.get_by_role("navigation").get_by_role("button", name=re.compile(rf"^{re.escape(label)}(\s|$)")).first.click()
                    page.wait_for_timeout(1200)
                    target = out / f"{pid}{tag}-{theme}.png"
                    page.screenshot(path=str(target))
                    print(f"wrote {target.relative_to(root)}")
                for fid, pid, label, steps in EXTRAS:
                    if args.only and pid not in args.only:
                        continue
                    page.get_by_role("navigation").get_by_role("button", name=re.compile(rf"^{re.escape(label)}(\s|$)")).first.click()
                    page.wait_for_timeout(1000)
                    try:
                        for step in steps:
                            page.get_by_role("button", name=re.compile(step)).first.click(timeout=4000)
                            page.wait_for_timeout(900)
                    except Exception as e:  # noqa: BLE001 - a missing button skips this extra
                        print(f"skipped {fid}: {e.__class__.__name__}")
                        page.keyboard.press("Escape")
                        continue
                    target = out / f"{fid}{tag}-{theme}.png"
                    page.screenshot(path=str(target))
                    print(f"wrote {target.relative_to(root)}")
                    page.keyboard.press("Escape")
                    page.wait_for_timeout(300)
                ctx.close()
            browser.close()
    finally:
        if sys.platform == "win32":
            subprocess.run(["taskkill", "/T", "/F", "/PID", str(server.pid)], capture_output=True)
        else:
            server.terminate()
    return 0


if __name__ == "__main__":
    sys.exit(main())
