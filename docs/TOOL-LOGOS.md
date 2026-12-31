# Tool server logos: provenance

**v0.13.0.** The desktop app now uses built-in letter tiles for Git and GitHub. No external compatibility logo ships in this category. The source notes below document earlier versions. See the [current inventory](licensing/assets.csv).

Every card in the Tools catalog has a mark on the left. `src/components/tools/ToolServerIcon.tsx`
picks one of three, by server id (`data/tools.json`):

1. **Logo.** `src/assets/tools/<server id>.svg` or `.png`, shown on the same neutral light tile as
   the engine and integration logos (`docs/ENGINE-LOGOS.md`, `docs/INTEGRATION-LOGOS.md`).
2. **Glyph.** Servers that are a function rather than a brand (Fetch, Filesystem, Memory,
   Sequential Thinking, Time, Everything, MarkItDown, the two code sandboxes) get one of Anvil's
   own icons on an accent tile.
3. **Monogram.** Products whose brand terms ask for written permission before their logo appears
   in another app keep a lettered tile in a colour close to the brand's. A colour is not a logo.

Deleting a logo file brings back the glyph or monogram; no code changes. The rules are the same as
for engine and integration logos: sources only from the project's own repository (pinned to a
commit) or official brand page; brand terms read first; every SVG checked for `<script>`, `on*`
attributes, external references, `<foreignObject>`, `<image>` and `<metadata>`, and must have a
`viewBox`. Every logo is a trademark of its owner. Anvil is not affiliated with, sponsored by or
endorsed by any of these projects or companies; a logo only identifies the tool a card is for.

## Artwork shipped after v0.11.3

The 29 December 2026 review kept only the unmodified Git and GitHub marks for the corresponding integrations. The notices include the Git credit and Octicons license. Context7 and SearXNG now use initials. Other products use Anvil’s own letters or glyphs. A project code license or an official download alone does not establish logo permission. See the [current file list](licensing/assets.csv).

## Historical sources for v0.11.3

These records preserve provenance for the [original distribution](licensing/v0.11.3-assets.csv), including artwork since removed.

Retrieved 2026-12-05. Each file was downloaded into its own empty folder, checked as above, and
copied byte for byte.

| Server id | File | Source (pinned) | Licence and brand terms | Notes |
|---|---|---|---|---|
| `github` | `github.svg` | https://raw.githubusercontent.com/primer/octicons/3373ca66d742139a82ba6cac8e25bde287b79c15/icons/mark-github-24.svg | GitHub's own Primer repo. brand.github.com/foundations/logo (read 2026-12-05): "Use a permitted GitHub logo to inform others that your project integrates with GitHub"; do not modify, recolour or imply that the project is by or endorsed by GitHub. | The Invertocat mark, no fill set, so it renders black. |
| `git` | `git.svg` | https://raw.githubusercontent.com/git/git-scm.com/d17095c184ea53041839e71e579857ef502018b4/static/images/logos/downloads/Git-Icon-1788C.svg | git-scm.com/community/logos: "Git Logo by Jason Long is licensed under the Creative Commons Attribution 3.0 Unported License." Attribution: this row. | The orange logomark. The server itself is the MCP reference git server; the logo identifies Git, the tool it works on. |
| `searxng` | `searxng.svg` | https://raw.githubusercontent.com/searxng/searxng/e734a72f5e87de5ab424006fb40b745c93dc9bbe/searx/static/themes/simple/img/favicon.svg | Repo is AGPL-3.0; no brand page or logo terms found. Silent, logo in the repo (the same basis as the koboldcpp engine logo). | The square magnifier mark, used instead of the README's wide wordmark. The MCP server is a community project (Ihor Sokoliuk); the logo identifies SearXNG, the search engine it queries. |
| `context7` | `context7.svg` | https://raw.githubusercontent.com/upstash/context7/a62040300196a8b07b3533a3fe6bdce906451c61/public/context7-icon.svg | Repo is MIT; no Upstash or Context7 brand terms found. Silent, logo in the project's own repo. | White mark on its own black rounded square. |

## Monograms (brand terms ask for permission)

| Server id | Why no logo (read 2026-12-05) |
|---|---|
| `brave-search` | brave.com/terms-of-use: "The trademarks and logos displayed on this website may not be used without the prior written consent of Brave". The branding page gives no separate grant. |
| `tavily` | tavily.com/brand: "Do not use Tavily brand assets without written consent from Tavily", except for licensees and resellers. |
| `duckdb` | duckdb.org/trademark_guidelines: "Any use of DuckDB Marks in dashboards, menus, marketplace listings, or developer consoles requires written approval." |
| `postgres` | postgresql.org/about/policies/trademarks: fair use covers the words only; for other uses "you must contact us for permission". |
| `duckduckgo` | duckduckgo.com/press/resources states the marks are DuckDuckGo's and puts the guidelines inside a zip; no grant for use in other apps was found. The MCP server is a community project. |
| `qdrant` | qdrant.tech/brand-resources says use must follow the "Qdrant Trademark Standards for Use", which are not published, and to ask info@qdrant.com. Unclear, so the monogram stays. |
| `playwright`, `chrome-devtools` | Microsoft and Google trademark guidelines do not allow their logos in other products without a licence. |
| `sqlite` | No logo terms found from the SQLite project, and the MCP server is a community project, not SQLite's own. |

Any of these can get a logo later with the owner's written permission: add the file and a row
above.

## Glyphs

`fetch` (globe), `filesystem` (folder), `memory` (memory), `sequential-thinking` (layers), `time`
(clock), `everything` (wrench), `markitdown` (file), `node-sandbox` and `llm-sandbox` (terminal).
The MCP reference servers would otherwise share the Model Context Protocol logo, which says nothing
about what each one does. MarkItDown is a Microsoft project (see above), and the Node.js logo is not
cleared for use in other products by the OpenJS Foundation trademark policy.
