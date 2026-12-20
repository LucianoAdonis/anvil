#!/usr/bin/env python3
"""Render the share images for the landing page and the GitHub repo.

    python scripts/og-image.py [--chromium /opt/pw-browsers/chromium]

Writes:
- docs/screenshots/site-home-og.png      1200x630, og:image / twitter:image of site/index.html and site/es/index.html
- docs/screenshots/repo-social-preview.png 1280x640, upload it in the repo's Settings > General > Social preview

Both are a card in the site's look (warm neutrals, ink text, D-DIN headline) with the home screenshot
(docs/screenshots/home-light.png) on the right. Rerun after the home screenshot or the tagline changes.
Needs `pip install playwright`; pass --chromium when Playwright's own browser is not installed.
"""

from __future__ import annotations

import argparse
import base64
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
SHOTS = ROOT / "docs" / "screenshots"


def data_url(path: Path, mime: str) -> str:
    return f"data:{mime};base64," + base64.b64encode(path.read_bytes()).decode()


def card(width: int, height: int) -> str:
    font = data_url(ROOT / "site" / "fonts" / "D-DIN-Bold.woff2", "font/woff2")
    mark = data_url(ROOT / "site" / "favicon.svg", "image/svg+xml")
    shot = data_url(SHOTS / "home-light.png", "image/png")
    return f"""<!doctype html><html><head><meta charset="utf-8"><style>
@font-face {{ font-family: "D-DIN"; src: url({font}) format("woff2"); font-weight: 700; }}
* {{ box-sizing: border-box; margin: 0; }}
body {{ width: {width}px; height: {height}px; overflow: hidden; background: #f3f3f1; color: #141518;
  font-family: -apple-system, "Segoe UI", system-ui, sans-serif; position: relative; }}
.text {{ position: absolute; left: 64px; top: 0; bottom: 0; width: 470px; display: flex; flex-direction: column;
  justify-content: center; gap: 26px; }}
.brand {{ display: flex; align-items: center; gap: 14px; font-family: "D-DIN"; font-size: 40px; }}
.brand img {{ width: 52px; height: 52px; border-radius: 4px; }}
h1 {{ font-family: "D-DIN"; font-size: 58px; line-height: 1.02; letter-spacing: -0.01em; }}
p {{ font-size: 23px; line-height: 1.4; color: #4f4e4a; }}
.foot {{ font-family: "D-DIN"; font-size: 22px; color: #141518; border-top: 1px solid #c9c8c2; padding-top: 16px; }}
.shot {{ position: absolute; left: 580px; top: 64px; width: 1000px; border: 1px solid #c9c8c2; border-radius: 4px;
  box-shadow: 0 4px 12px rgba(20,21,24,.1), 0 16px 40px rgba(20,21,24,.14); }}
</style></head><body>
<div class="text">
  <div class="brand"><img src="{mark}" alt=""><span>Anvil</span></div>
  <h1>Run local AI models without the guesswork.</h1>
  <p>Install engines, find models that fit your PC, chat with tools and benchmark them. Free and open source.</p>
  <div class="foot">anvil.neorgon.com &middot; Windows &middot; macOS</div>
</div>
<img class="shot" src="{shot}" alt="">
</body></html>"""


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--chromium", help="path to a Chromium binary")
    args = ap.parse_args()
    targets = [("site-home-og.png", 1200, 630), ("repo-social-preview.png", 1280, 640)]
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=args.chromium) if args.chromium else p.chromium.launch()
        for name, w, h in targets:
            page = browser.new_page(viewport={"width": w, "height": h}, device_scale_factor=1)
            page.set_content(card(w, h))
            page.evaluate("document.fonts.ready")
            page.wait_for_timeout(200)
            page.screenshot(path=str(SHOTS / name))
            page.close()
            print(f"Wrote docs/screenshots/{name} ({w}x{h})")
        browser.close()


if __name__ == "__main__":
    main()
