# Publish news and engine listings

Once a desktop release includes the reader, editorial changes only need a GitHub Pages deployment. There is no desktop version bump, release tag, API key or separate server.

## Publish from GitHub

1. Open [data/feed.json on GitHub](https://github.com/LucianoAdonis/anvil/edit/main/data/feed.json). Copy an existing object inside the array, separating entries with commas. Give it a new ID, change the dates and write the text.
2. Open a pull request. Check the feed validation in CI and review the copy. For an engine, verify the project owns the repository and documents the listed platforms. Check that it really offers an OpenAI-compatible server before describing it that way.
3. Merge to `main`. The [Pages workflow](https://github.com/LucianoAdonis/anvil/actions/workflows/pages.yml) builds both landing pages and [feed/v1.json](https://anvil.neorgon.org/feed/v1.json) together.
4. After deployment, check [English](https://anvil.neorgon.org/#updates) and [Spanish](https://anvil.neorgon.org/es/#updates). In the desktop app, choose **Refresh feed** on Home or Engines. **All platforms** also shows projects for other machines.

To fix an entry, keep its ID and edit the content. To withdraw it, remove the object. To undo an entire change, revert the content in a **new** commit on `main`. The next Pages run supplies a higher revision, even on the same day. Re-running an old deployment can serve an older revision that readers with newer copies will reject.

## Short news

```json
{
  "kind": "news",
  "id": "benchmark-cards",
  "published": "2026-12-23",
  "title": {
    "en": "Share a benchmark card",
    "es": "Comparte una tarjeta de benchmark"
  },
  "body": {
    "en": "Open Benchmarks and choose Make a card.",
    "es": "Abre Benchmarks y elige Make a card."
  }
}
```

For a temporary notice add `"expires": "2027-01-05"`. A title can have 180 characters and a body 360. Provide both fields in the same languages. One language is enough. Readers fall back to the available translation.

For a longer article, use the existing [blog sources](../site/blog/posts/) and run `python3 scripts/site-blog.py`. Commit the post and generated blog files. The publisher pairs English and Spanish Atom entries by slug and includes up to 12 recent articles. The link opens the language of the displayed title.

## Engine listing

```json
{
  "kind": "engine",
  "id": "omlx",
  "name": "oMLX",
  "repo": "jundot/omlx",
  "platforms": ["macos-arm64"],
  "published": "2026-12-26",
  "expires": "2027-03-26",
  "description": {
    "en": "Local inference server for Apple Silicon.",
    "es": "Servidor de inferencia local para Mac con chip de Apple."
  }
}
```

The [oMLX project](https://github.com/jundot/omlx) is the first example. It has not been tested with Anvil. Use the official GitHub `owner/repo`, a name of up to 60 characters, and descriptions of up to 240 characters each. Choose one or more of `windows-x64`, `macos-arm64`, `macos-x64`, `linux-x64`, `linux-arm64`. Review each listing within 90 days. To renew it, verify the project again and update both dates.

Listings open project pages. Users who already run a compatible server can add it themselves in **Settings → Engine discovery → Extra servers**. Feed items cannot change a port, set an address, download software or run a command. Native installation and launch support still require tested code and a desktop release.

## Rules for both kinds

- Use plain text without HTML, URLs or line breaks. Include only documented fields. Use `en`, `es` or both.
- Keep each ID unique within its kind. Use lowercase ASCII letters and digits with single hyphens between words, up to 64 characters. People who hide an entry also hide edits to the same ID. They can restore it locally.
- Dates are UTC days in `YYYY-MM-DD` format. The publication day is included. The expiry day is excluded. Future entries are **public** in Git and the snapshot, even while hidden in the UI. Never put embargoed material or secrets in the file.
- Archive old entries by removing them. Keep at most 50 editorial entries, including expired ones, and the complete generated snapshot under 64 KiB.

## Preview locally

From the repository root, use Python 3 and a temporary staging directory. Serving the source `site/` directory directly skips feed generation.

```sh
python3 scripts/site-blog.py --check
python3 -B scripts/test_site_feed.py
preview=$(mktemp -d)
cp -R site/. "$preview/"
python3 scripts/site_feed.py --revision 1 --out "$preview"
python3 -m http.server 8088 --bind 127.0.0.1 --directory "$preview"
```

Open [the preview](http://127.0.0.1:8088/#updates) or [the Spanish preview](http://127.0.0.1:8088/es/#updates). The browser app preview uses fixtures. The desktop reader always uses the production HTTPS URL.

## Delivery and offline behavior

- [The publisher](../scripts/site_feed.py) validates the input and renders both pages from the same snapshot. The endpoint uses `schema: 1`, a positive integer `revision` from the Pages workflow run number, and an `items` array. Preserve that workflow's numbering. If the format needs incompatible changes, keep serving v1 for existing readers.
- [The reader](../crates/anvil-core/src/feed.rs) starts with the short news and listings bundled at build time. It reads the last valid snapshot from `hub/feed-v1.json` when available. Even an empty published list supersedes bundled content. Content changes reach each device on its next successful manual refresh.
- A refresh can reuse the server's ETag. Redirects, timeouts, malformed data, older revisions and conflicting copies of the same revision leave the saved content intact. Platform and language selection and hidden items stay on the device. See [Privacy and safety](PRIVACY-AND-SAFETY.md).
- This public feed uses HTTPS and is independent of the signed app updater and release-pinned model catalogs. It has no authority to update either.

## Keep both domains working

GitHub Pages publishes one build at [anvil.neorgon.com](https://anvil.neorgon.com/). Keep that custom domain, its DNS and HTTPS in place. Through v0.13.1, desktop readers fetch the [original JSON URL](https://anvil.neorgon.com/feed/v1.json) and reject redirects. New builds use [anvil.neorgon.org](https://anvil.neorgon.org/feed/v1.json). Both URLs must respond directly with the same JSON and support conditional requests with an ETag.

The Cloudflare Worker in [scripts/site-worker.mjs](../scripts/site-worker.mjs) reads that Pages build for the new domain. Normal posts and site edits need only a Pages deployment. For changes to the Worker or its route, run `node --test scripts/site-worker.test.mjs` and `npx wrangler@4 deploy` from the repository root with access to the Neorgon zone.

Only top-level HTML pages move visitors to the new address. Existing embedded cards and Atom subscriptions still work on the original host. Atom IDs remain stable while article links use the new domain. Desktop updates use the signed GitHub Releases manifest independently of both sites.
