#!/usr/bin/env python3
"""Render the machine drawings on the landing page: site/machines/<name>.webp.

    pip install playwright pillow && playwright install chromium
    pnpm install          # three.js comes from node_modules
    python scripts/machine-art.py

The drawings are our own: scripts/machine-art.html models them with three.js. They are generic
shapes with no brand marks, so no manufacturer's photo is needed. The laptop's screen shows
site/favicon.svg. Set CHROMIUM to use a browser Playwright did not install.
"""

from __future__ import annotations

import functools
import http.server
import io
import os
import threading
from pathlib import Path

from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "site" / "machines"
MACHINES = ("graphics-card", "laptop")
WIDTH = 720  # twice the widest size on the page


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args: object) -> None:
        pass


def main() -> None:
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    OUT.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=os.environ.get("CHROMIUM") or None)
        page = browser.new_page(viewport={"width": 1200, "height": 720}, device_scale_factor=2)
        page.on("pageerror", lambda error: print("page error:", error))
        for name in MACHINES:
            page.goto(f"http://127.0.0.1:{server.server_port}/scripts/machine-art.html?machine={name}")
            page.wait_for_function("window.artReady === true", timeout=120_000)
            image = Image.open(io.BytesIO(page.locator("canvas").screenshot(omit_background=True))).convert("RGBA")
            image = image.crop(image.getchannel("A").point(lambda a: 255 if a > 8 else 0).getbbox())
            image = image.resize((WIDTH, round(image.height * WIDTH / image.width)), Image.LANCZOS)
            image.save(OUT / f"{name}.webp", quality=88, method=6)
            print(f"{name}.webp {image.width}x{image.height} {(OUT / f'{name}.webp').stat().st_size // 1024} KB")
        browser.close()


if __name__ == "__main__":
    main()
