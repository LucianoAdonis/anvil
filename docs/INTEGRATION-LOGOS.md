# Integration logos: provenance

**v0.13.0.** The desktop app now uses built-in letter tiles for curl. No external compatibility logo ships in this category. The source notes below document earlier versions. See the [current inventory](licensing/assets.csv).

The Integrations page shows one tile per tool it can configure. `src/components/IntegrationIcon.tsx`
picks up `src/assets/integrations/<tool id>.svg` or `.png` and shows it on the same light, neutral
tile the engine logos use (see `docs/ENGINE-LOGOS.md`). A tool without a file keeps its lettered
tile, drawn like the engine monograms with the tool's own colour (`tool_info` in
`crates/anvil-core/src/integrations.rs`). Deleting a file brings the monogram back; no code changes.

Rules, the same as for engine logos:

- Sources only from the project's own repository (pinned to a commit) or its official brand page
  (with the retrieval date). No third-party icon packs.
- Check the project's trademark or brand terms before adding a file. Where they ask for
  permission first, or forbid use in other apps, keep the monogram.
- Every SVG is checked for `<script>`, `on*` attributes, external references and
  `<foreignObject>`, and must have a `viewBox`.
- Add a row below for every file: source URL, licence and trademark note, changes.
- Every logo is a trademark of its owner. Anvil is not affiliated with, sponsored by or endorsed
  by any of these projects or companies; the logo only identifies the tool a setup is for.

## Artwork shipped after v0.11.3

The 29 December 2026 review kept only the unaltered curl symbol under the [curl logo guidelines](https://curl.se/logo/). Even the Python symbol with an adjusted SVG view box now uses initials. Other products use Anvil’s own letters or glyphs. A project code license or an official download alone does not establish logo permission. See the [current file list](licensing/assets.csv).

## Historical sources for v0.11.3

These records preserve provenance for the [original distribution](licensing/v0.11.3-assets.csv), including artwork since removed.

Retrieved 2026-12-01, after the owner's go-ahead. Seven tools ship an official file; four keep
their monogram. Every file below was downloaded into its own empty folder, checked (SVG: has a
`viewBox`, no `<script>`, `on*` attributes, `<foreignObject>`, external `href`/`xlink:href`,
remote `url()`, `<image>`, comments or `<metadata>`; PNG: valid signature, sane size) and only
then copied here. In the app every logo sits on the neutral light tile in both themes; all seven
were checked at 34px and 28px on the light and dark backgrounds.

| Tool id | File | Source (pinned) | Licence and trademark note | Changes and display notes |
|---|---|---|---|---|
| `claude-code` | none, monogram | none | anthropics/claude-code declares no licence; Anthropic's trademark terms were not shown to allow this use. | Monogram kept, as decided. |
| `opencode` | `opencode.svg` | https://raw.githubusercontent.com/anomalyco/opencode/40ce89c032d204f6dd5e0f0c59e4d4ade59aff2b/packages/identity/mark-light.svg | Code is MIT. Brand page https://opencode.ai/brand (read 2026-12-01): "OpenCode and the OpenCode logo are trademarks of Anomaly"; tools that work with OpenCode "can say so"; do not imply endorsement, do not recolour, stretch or put other words next to the logo; light version on light backgrounds. | None, byte for byte. The square logo (dark ink on its own `#FDFCFC` square), used instead of the README's wide `logo-ornate-light.svg` wordmark, because the brand page says logo and wordmark are separate and the tile is square. The off-white square shows faintly on the tile in dark mode. |
| `continue` | `continue.svg` | https://raw.githubusercontent.com/continuedev/continue/5522c6f44ca0ac3528b37244818fbfa39b5af470/docs/logo/light.svg | Code is Apache-2.0 (no trademark grant, section 6). No brand page found (continue.dev/brand is a 404) and no brand note in the repo: silent, permissive licence, logo in the repo. | None, byte for byte. The black hexagon mark, used instead of the IntelliJ `pluginIcon.svg` (same mark on a pale grey circle). |
| `aider` | `aider.png` | https://raw.githubusercontent.com/Aider-AI/aider/5dc9490bb35f9729ef2c95d00a19ccd30c26339c/aider/website/assets/icons/android-chrome-192x192.png | Code is Apache-2.0 (no trademark grant). No brand note in the repo or on aider.chat: silent, permissive licence, logo in the repo. | Text and time chunks (`tEXt`, `zTXt`, `tIME`) removed; pixels untouched. 192x192 RGB with its own dark green background and the green pixel "a". The wide `logo.svg` wordmark (embedded font) was not used: unreadable at tile size. |
| `cline` | none, monogram | candidate `apps/cline-hub/src/webview/public/icon.svg` in cline/cline (Apache-2.0), not downloaded | cline.bot/brand offers downloads but its readable text states no usage terms; cline.bot/tos section 4.2 reserves all rights in logos and prohibits use "not expressly permitted". Unclear, so the monogram stays. | Ask Cline (or read the guidelines inside their brand kit) before adding. |
| `roo-code` | `roo-code.svg` | https://raw.githubusercontent.com/RooCodeInc/Roo-Code/b867ec9145750d0ae1ff7f02d35406e9bf2a0b16/src/assets/images/roo-logo.svg | Code is Apache-2.0 (no trademark grant). No brand note in the repo; roocode.com/brand now serves the Roomote site with no brand terms. Silent, permissive licence, logo in the repo. | None, byte for byte. Fill is `currentColor`, which renders black inside an `<img>`. |
| `zed` | `zed.svg` | https://raw.githubusercontent.com/zed-industries/zed/e09d1f018fca98faff8e8eb3c8beddf9d29e2231/assets/images/zed_logo.svg | Code is GPL/AGPL/Apache. Brand page https://zed.dev/brand (read 2026-12-01): name and logos are trademarks of Zed Industries; no use that implies an official connection or endorsement, no merchandise without consent; logo only in brand blue, full white or full black, undistorted. | None, byte for byte. Full black, one of the allowed colours. |
| `open-webui` | none, monogram | candidate `backend/open_webui/static/favicon.svg` in open-webui/open-webui at 926f826eaef6179c092a936eede6c7363e425975, not downloaded | The Open WebUI License (read in full) is BSD-style plus clause 4, which only forbids altering or removing Open WebUI branding in deployments of Open WebUI itself; clause 3 forbids using the names to endorse or promote derived products without written permission. Nothing grants use of the logo in another app, so it does not clearly allow it. | Monogram kept. |
| `curl` | `curl.svg` | https://raw.githubusercontent.com/curl/curl-www/ec959e3d81374dea662a5fbd390fba4840aea91f/logo/curl-symbol.svg (same file as https://curl.se/logo/curl-symbol.svg) | curl licence. https://curl.se/logo (read 2026-12-01): free to use the images to show "your product's use of curl", and to resize and host them yourself. | None, byte for byte. The curl symbol in curl blue `#093754` and green `#0f564d`. |
| `python` | `python.svg` | https://raw.githubusercontent.com/python/cpython/67404796e48cf6f5bf4047764ea0a5f8f07c5828/PC/icons/logo.svg | PSF licence. PSF Trademark Usage Policy (https://www.python.org/psf/trademarks/, read 2026-12-01), "Uses that Never Require Approval": stating that software is compatible with Python may use the unaltered logos without prior approval, commercial use included. | Added `viewBox="0 0 238 237"` (the file had only width and height); the artwork is unaltered. The two-snake mark from the CPython repo (python.org's community logos are wordmark lockups only). |
| `typescript` | none, monogram | none | Microsoft trademark guidelines are restrictive. | Monogram kept, as decided. |
