"""Render the Anvil brand rasters from the SVG sources in assets/.

Sources (edit these, never the PNGs):
  assets/anvil-mark.svg      one-colour glyph (currentColor)
  assets/favicon.svg         the mark on its full-bleed tile: favicon, small logo
  assets/anvil-icon.svg      the app icon (tile with platform margin), 1024 px
  assets/anvil-wordmark.svg  mark plus "Anvil", for docs and slides

Outputs:
  assets/anvil-icon-1024.png          input for `pnpm tauri icon`
  site/favicon.svg, favicon.ico (16/32/48), apple-touch-icon.png (180),
  site/icon-192.png, icon-512.png, site/site.webmanifest
  public/favicon.svg, public/favicon-32.png   (the desktop app's own page icon)
  src-tauri/icons/icon.ico            Windows app, shortcuts and installer artwork

After `pnpm tauri icon assets/anvil-icon-1024.png`, restore the platform-specific artwork with
`python scripts/brand.py --windows-only` and `bash scripts/macos-icon.sh` on macOS.

Rendering uses Playwright's Chromium (no Pillow or cairo needed). The ICO is written by hand with
PNG-encoded frames, which every browser and Windows since Vista read.

Usage: python scripts/brand.py            (add --channel msedge to use the installed Edge)
"""

from __future__ import annotations

import argparse
import json
import shutil
import struct
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"
SITE = ROOT / "site"
PUBLIC = ROOT / "public"
TAURI_ICONS = ROOT / "src-tauri" / "icons"


def render(page, svg: Path, size: int, bg: str | None = None, square: bool = False, *, windows: bool = False) -> bytes:
    """Draw an SVG file at size x size CSS pixels and return PNG bytes. square drops the corner radius."""
    markup = svg.read_text(encoding="utf-8")
    if square:
        markup = markup.replace('rx="7"', 'rx="0"').replace('rx="6.5"', 'rx="0"')
    if windows:
        # Keep one silhouette across Explorer, Start and taskbar scaling levels.
        # The unpadded artwork leaves a small white rim even at 16 px.
        markup = (
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">'
            '<rect width="64" height="64" rx="14" fill="#fff"/>'
            f'<g transform="translate(2 2) scale(.9375)">{markup}</g></svg>'
        )
    background = bg or "transparent"
    page.set_viewport_size({"width": size, "height": size})
    page.set_content(
        "<!doctype html><html><head><style>html,body{margin:0;padding:0;background:%s}"
        "body>svg{display:block;width:%dpx;height:%dpx}</style></head><body>%s</body></html>"
        % (background, size, size, markup)
    )
    return page.locator("svg").first.screenshot(omit_background=bg is None)


def write_ico(path: Path, frames: list[tuple[int, bytes]]) -> None:
    """ICO container with PNG frames: header, one 16-byte entry per frame, then the PNG data."""
    header = struct.pack("<HHH", 0, 1, len(frames))
    offset = 6 + 16 * len(frames)
    entries, blobs = b"", b""
    for size, png in frames:
        dim = 0 if size >= 256 else size
        entries += struct.pack("<BBBBHHII", dim, dim, 0, 0, 1, 32, len(png), offset)
        offset += len(png)
        blobs += png
    path.write_bytes(header + entries + blobs)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--channel", default=None, help="browser channel, e.g. msedge (default: Playwright Chromium)")
    ap.add_argument("--windows-only", action="store_true", help="only rebuild the Windows ICO")
    args = ap.parse_args()

    fav = ASSETS / "favicon.svg"
    icon = ASSETS / "anvil-icon.svg"

    with sync_playwright() as p:
        if args.channel:
            browser = p.chromium.launch(channel=args.channel)
        else:
            try:
                browser = p.chromium.launch()
            except Exception:  # Playwright's own Chromium not downloaded: use the installed Edge
                browser = p.chromium.launch(channel="msedge")
        page = browser.new_page(device_scale_factor=1)

        sizes = (16, 20, 24, 28, 32, 36, 40, 48, 64, 96, 128, 256)
        write_ico(TAURI_ICONS / "icon.ico", [(s, render(page, fav, s, windows=True)) for s in sizes])
        if args.windows_only:
            browser.close()
            print("brand: wrote src-tauri/icons/icon.ico")
            return

        (ASSETS / "anvil-icon-1024.png").write_bytes(render(page, icon, 1024))

        write_ico(SITE / "favicon.ico", [(s, render(page, fav, s)) for s in (16, 32, 48)])
        # iOS rounds the corners itself and fills transparency with black, so the touch icon is the
        # tile drawn square and opaque.
        (SITE / "apple-touch-icon.png").write_bytes(render(page, fav, 180, bg="#0b121b"))
        (SITE / "icon-192.png").write_bytes(render(page, icon, 192))
        (SITE / "icon-512.png").write_bytes(render(page, icon, 512))
        (PUBLIC / "favicon-32.png").write_bytes(render(page, fav, 32))
        browser.close()

    shutil.copyfile(fav, SITE / "favicon.svg")
    shutil.copyfile(fav, PUBLIC / "favicon.svg")

    manifest = {
        "name": "Anvil",
        "short_name": "Anvil",
        "description": "Run local AI models without the guesswork.",
        "start_url": "/",
        "display": "standalone",
        "background_color": "#0b121b",
        "theme_color": "#0b121b",
        "icons": [
            {"src": "/icon-192.png", "sizes": "192x192", "type": "image/png"},
            {"src": "/icon-512.png", "sizes": "512x512", "type": "image/png"},
            {"src": "/favicon.svg", "sizes": "any", "type": "image/svg+xml"},
        ],
    }
    (SITE / "site.webmanifest").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print("brand: wrote assets/anvil-icon-1024.png, site/ favicons and manifest, public/ favicons, src-tauri/icons/icon.ico")


if __name__ == "__main__":
    main()
