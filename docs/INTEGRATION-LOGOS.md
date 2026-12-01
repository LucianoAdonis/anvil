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

Status on 2026-12-01: no official files are shipped yet. Every tool shows its monogram. Fetching
the files was left for an explicit go-ahead, because each one is a download from an outside
site; the places to look are listed so the next pass only has to verify terms and copy files.

| Tool id | File | Where to look | Terms to check |
|---|---|---|---|
| `claude-code` | none, monogram | Anthropic's brand or press page | Anthropic trademark terms |
| `opencode` | none, monogram | the opencode repository's assets | repository licence and any brand note |
| `continue` | none, monogram | the continuedev/continue repository | repository licence and any brand note |
| `aider` | none, monogram | the Aider-AI/aider repository or aider.chat | repository licence and any brand note |
| `cline` | none, monogram | the cline/cline repository | repository licence and any brand note |
| `roo-code` | none, monogram | the RooCodeInc/Roo-Code repository | repository licence and any brand note |
| `zed` | none, monogram | zed.dev brand page or the zed-industries/zed repository | Zed's brand guidelines |
| `open-webui` | none, monogram | the open-webui/open-webui repository | its licence has a branding clause; read it first |
| `curl` | none, monogram | curl.se logo page | curl's logo terms |
| `python` | none, monogram | python.org | PSF trademark usage policy |
| `typescript` | none, monogram | the microsoft/TypeScript-Website repository | Microsoft trademark guidelines |
