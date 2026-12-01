# Integration logos: provenance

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

## Table

Status on 2026-12-01: no official files are shipped yet; every tool shows its monogram. Fetching
them is waiting for the owner's explicit go-ahead, because each one is a download from an outside
site. Candidate files were located by listing each repository (nothing was downloaded); their
brand terms still have to be read before a file is added.

| Tool id | File | Candidate (repository, path, size) | Repo licence | Terms to check before adding |
|---|---|---|---|---|
| `claude-code` | none, monogram | none in anthropics/claude-code | none declared | Anthropic's trademark and brand terms; keep the monogram unless they allow it |
| `opencode` | none, monogram | anomalyco/opencode (was sst/opencode), `.github/assets/logo-ornate-light.svg`, 1 KB | MIT | any brand note in the repo |
| `continue` | none, monogram | continuedev/continue, `extensions/intellij/src/main/resources/META-INF/pluginIcon.svg`, 2 KB | Apache-2.0 (no trademark grant) | any brand note |
| `aider` | none, monogram | Aider-AI/aider, `aider/website/assets/logo.svg`, 6 KB | Apache-2.0 (no trademark grant) | any brand note |
| `cline` | none, monogram | cline/cline, `apps/cline-hub/src/webview/public/icon.svg`, 4 KB | Apache-2.0 (no trademark grant) | any brand note |
| `roo-code` | none, monogram | RooCodeInc/Roo-Code, `src/assets/images/roo-logo.svg`, 1 KB | Apache-2.0 (no trademark grant) | any brand note |
| `zed` | none, monogram | zed-industries/zed, `assets/images/zed_logo.svg`, 1 KB | mixed (GPL, AGPL, Apache) | Zed's brand guidelines on zed.dev |
| `open-webui` | none, monogram | open-webui/open-webui, `backend/open_webui/static/favicon.svg`, 29 KB | custom, with a branding clause | the licence's branding clause, read in full first |
| `curl` | none, monogram | curl.se logo page | curl licence | curl's logo terms |
| `python` | none, monogram | python.org | PSF | PSF trademark usage policy |
| `typescript` | none, monogram | microsoft/TypeScript-Website | MIT | Microsoft trademark guidelines (usually restrictive; likely keep the monogram) |
