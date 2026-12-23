#!/usr/bin/env python3
"""Render the card page's share image: docs/screenshots/site-card-og.png, 1200x630.

    python scripts/card-og.py [--chromium /opt/pw-browsers/chromium]

Every card link previews with this one picture (the card's own data never reaches the site), so it
shows a card without any numbers: a number here would read as the sender's.
Needs `pip install playwright`.
"""

from __future__ import annotations

import argparse
import base64
import re
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "docs" / "screenshots" / "site-card-og.png"


def page_html() -> str:
    font = base64.b64encode((ROOT / "site" / "fonts" / "D-DIN-Bold.woff2").read_bytes()).decode()
    paths = "".join(re.findall(r"<path[^>]*/>", (ROOT / "assets" / "anvil-mark.svg").read_text(encoding="utf-8")))
    ticks = "".join("<i></i>" for _ in range(72))
    return f"""<!doctype html><html><head><meta charset="utf-8"><style>
@font-face {{ font-family: "D-DIN"; src: url(data:font/woff2;base64,{font}) format("woff2"); font-weight: 700; }}
* {{ box-sizing: border-box; margin: 0; }}
body {{ width: 1200px; height: 630px; overflow: hidden; background: #dcdbd6; font: 700 40px "D-DIN"; position: relative; }}
.card {{ position: absolute; width: 860px; height: 470px; border-radius: 14px; padding: 56px; }}
.back {{ right: 70px; top: 50px; background: #f8f8f6; transform: rotate(4deg); box-shadow: 0 0 0 1px #c9c8c2; }}
.front {{ left: 90px; top: 90px; background: #121316; color: #f7f5f1; display: flex; flex-direction: column; justify-content: space-between; }}
h1 {{ font-size: 86px; line-height: 1; }}
.ticks {{ display: flex; justify-content: space-between; height: 56px; }}
.ticks i {{ width: 4px; background: #f7f5f1; }}
.foot {{ display: flex; justify-content: space-between; align-items: center; color: #a9a59e; }}
.brand {{ display: flex; align-items: center; gap: 12px; color: #f7f5f1; }}
</style></head><body>
<div class="card back"></div>
<div class="card front">
  <h1>See what my computer can run</h1>
  <div class="ticks">{ticks}</div>
  <div class="foot"><span>Open the card and flip it</span><span class="brand"><svg viewBox="0 0 32 32" width="48" height="48">{paths}</svg>Anvil</span></div>
</div>
</body></html>"""


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--chromium", help="path to a Chromium binary")
    args = ap.parse_args()
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=args.chromium)
        page = browser.new_page(viewport={"width": 1200, "height": 630})
        page.set_content(page_html())
        page.evaluate("document.fonts.ready")
        page.screenshot(path=str(OUT))
        browser.close()
    print(f"Wrote {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
