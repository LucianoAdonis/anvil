# Engine logos on the site

Copies of the official engine logos in `src/assets/engines/`, shown in the site's Engines section
only to identify the software Anvil works with. Provenance, licences and trademark notes for every
file are in `docs/ENGINE-LOGOS.md`; the same rules apply here.

- SVG files and `koboldcpp.png` are byte-for-byte copies.
- `jan.png`, `llamafile.png`, `llamaswap.png` and `textgen.png` are downscaled to 128 px (macOS
  `sips -Z 128`) so the page stays light; nothing else was changed.
- LocalAI and TabbyAPI keep a lettered monogram, as in the app. `msty.svg` is not copied because
  Msty is not in the site's engine list.

If a logo is removed from the app, remove it here too and the site falls back to the monogram.
