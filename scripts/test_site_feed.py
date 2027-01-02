"""Offline checks for the GitHub Pages feed."""

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import site_feed as feed


class FeedTests(unittest.TestCase):
    def setUp(self):
        self.listing = dict(kind="engine", id="sample", name="Sample", repo="team/sample",
                            platforms=["macos-arm64"], published="2026-12-26",
                            expires="2027-03-26", description={"en": "Read & explore"})
        self.news = dict(kind="news", id="hello", published="2026-12-12",
                         title={"es": "Hola"}, body={"es": "Lee & comparte"})

    def test_production_snapshot_and_templates(self):
        entries = feed.read_source()
        snapshot = feed.build(entries, 42)
        with tempfile.TemporaryDirectory() as folder:
            out = Path(folder)
            feed.publish(out, snapshot)
            self.assertEqual(json.loads((out / "feed/v1.json").read_text(encoding="utf-8")), snapshot)
            for lang in ("", "es"):
                page = (out / lang / "index.html").read_text(encoding="utf-8")
                self.assertNotIn("<!-- feed:", page)
                self.assertEqual(page.count("data-published="), len(snapshot["items"]))

    def test_latest_release_leads_the_feed_and_links_to_public_verification(self):
        items = feed.build(feed.read_source(), 42)["items"]
        news, article, benchmark = items[:3]
        self.assertEqual((news["kind"], news["id"]), ("news", "anvil-0-15-1-release"))
        self.assertEqual((article["kind"], article["id"]), ("article", "anvil-0-15-1"))
        self.assertEqual((benchmark["kind"], benchmark["id"]), ("article", "anvil-0-15-0"))
        self.assertNotIn("anvil-0-15-0-release", [item["id"] for item in items])
        self.assertIn("repeat-engine-update", [item["id"] for item in items])
        for lang, prefix, label in (("en", "", "Refresh feed"), ("es", "es/", "Actualizar novedades")):
            page = (feed.SITE / prefix / "index.html").read_text(encoding="utf-8")
            self.assertIn('href="blog/anvil-0-15-1/"', page)
            self.assertIn("v0.15.1", news["title"][lang])
            self.assertIn("18", news["body"][lang])
            taskbar = "taskbar" if lang == "en" else "barra de tareas"
            self.assertIn(taskbar, news["body"][lang])
            self.assertIn('href="/' + prefix + 'blog/anvil-0-15-1/"', feed.render_item(article, lang))
            blog = feed.SITE / prefix / "blog"
            post = (blog / "anvil-0-15-1/index.html").read_text(encoding="utf-8")
            for text in (label, taskbar, "releases/tag/v0.15.1", "docs/releases/0.15.1-verification.md",
                         "https://doi.org/10.5281/zenodo.25901989", "https://orcid.org/0009-0008-8239-8011",
                         'href="/' + prefix + 'blog/anvil-0-15-0/"'):
                self.assertIn(text, post)
            prior = (blog / "anvil-0-15-0/index.html").read_text(encoding="utf-8")
            for text in ("b13368", "b13865", "docs/releases/0.15.0-verification.md", label):
                self.assertIn(text, prior)
            self.assertIn("/blog/anvil-0-15-0/comparison.md",
                          (blog / "llama-cpp-update/index.html").read_text(encoding="utf-8"))

    def test_release_articles_keep_their_own_citations_and_localized_worksheets(self):
        for version, record in (("0.13.0", "25834240"), ("0.13.1", "25843091"), ("0.14.0", "25865040"),
                                ("0.15.0", "25888338")):
            for lang, prefix in (("en", ""), ("es", "es/")):
                with self.subTest(version=version, lang=lang):
                    slug = "anvil-" + version.replace(".", "-")
                    blog = feed.SITE / prefix / "blog"
                    title = feed.read_posts(blog / "feed.xml", lang)[slug][1]
                    self.assertIn("v" + version, title)
                    post = (blog / slug / "index.html").read_text(encoding="utf-8")
                    for target in ("/" + prefix + "blog/llama-cpp-update/", 'href="comparison.md"',
                                   "issues/new?template=benchmark-submission.yml", "CONTRIBUTING.md",
                                   "https://orcid.org/0009-0008-8239-8011", "releases/tag/v" + version):
                        self.assertIn(target, post)
                    if version == "0.13.1":
                        self.assertIn("4,646" if lang == "en" else "4.646", post)
                    template = (blog / slug / "comparison.md").read_text(encoding="utf-8")
                    for text in (post, template):
                        self.assertIn("https://doi.org/10.5281/zenodo." + record, text)
                    self.assertIn("TTFT", template)
                    self.assertIn("4K", template)
                    fields = ("thinking", "parallel slots") if lang == "en" else ("razonamiento", "cupos en paralelo")
                    for field in fields:
                        self.assertIn(field, template.lower())

    def test_pilot_links_and_expiry(self):
        snapshot = feed.build(feed.read_source(), 42)
        news = next(row for row in snapshot["items"] if row["id"] == "repeat-engine-update")
        slug = "llama-cpp-update"
        article = next(row for row in snapshot["items"] if row["id"] == slug)
        for lang, prefix in (("en", ""), ("es", "es/")):
            self.assertIn(lang, news["body"])
            self.assertIn('href="/' + prefix + 'blog/' + slug + '/"', feed.render_item(article, lang))
            page = (feed.SITE / prefix / "index.html").read_text(encoding="utf-8")
            self.assertIn('data-pilot-until="' + news["expires"] + '"', page)
            post = (feed.SITE / prefix / "blog" / slug / "index.html").read_text(encoding="utf-8")
            self.assertIn("issues/new?template=benchmark-pilot.yml", post)
            self.assertIn("issues/new?template=benchmark-submission.yml", post)
        self.assertTrue((feed.SITE.parent / ".github/ISSUE_TEMPLATE/benchmark-pilot.yml").is_file())

    def test_escaped_content_canonical_links_and_language_fallback(self):
        item = feed.render_item(self.listing, "es")
        self.assertIn('href="https://github.com/team/sample"', item)
        self.assertIn("Read &amp; explore", item)
        self.assertIn('data-expires="2027-03-26"', item)
        self.assertIn("Lee &amp; comparte", feed.render_item(self.news, "en"))
        article = dict(kind="article", id="example", published="2026-12-12", title={"es": "Prueba"})
        self.assertIn('href="/es/blog/example/"', feed.render_item(article, "en"))
        article["title"]["en"] = "Test"
        self.assertIn('href="/blog/example/"', feed.render_item(article, "en"))

    def test_news_requires_matching_languages_and_plain_text(self):
        self.assertIn(self.news, feed.build([self.news], 4)["items"])
        for patch in [dict(body={"en": "Hi"}), dict(url="https://example.org"),
                      dict(title={"es": "<script>"}), dict(expires="2026-12-11")]:
            with self.subTest(patch=patch), self.assertRaises(ValueError):
                feed.build([{**self.news, **patch}], 4)

    @patch.object(feed, "read_posts", lambda path, lang: {"test": ("2026-12-21", lang)})
    def test_posts_are_merged_by_slug_and_all_items_are_stable(self):
        example = feed.build([self.listing], 1)
        self.assertEqual(example, feed.build([self.listing], 1))
        posts = [i for i in example["items"] if i["kind"] == "article"]
        self.assertEqual(posts, [dict(kind="article", id="test", published="2026-12-21",
                                      title={"en": "en", "es": "es"})])
        self.assertIn(self.listing, example["items"])

    def test_invalid_listings_cannot_reach_the_output(self):
        for patch in [
            {"command": "example"}, {"download": "https://example.com"},
            {"repo": "../other"}, {"repo": "o/r/releases"}, {"repo": "o/r?ref=ad"},
            {"repo": "https://example.com"}, {"platforms": ["other"]},
            {"name": "<script>"}, {"description": {"en": "line one\nline two"}},
            {"published": "2026-02-30"}, {"expires": self.listing["published"]},
        ]:
            with self.subTest(patch=patch), self.assertRaises(ValueError):
                feed.build([{**self.listing, **patch}], 2)

    def test_duplicates_overflow_and_bad_revision_fail(self):
        for entries, rev in [([self.listing] * 2, 1), ([], 0), ([], True), ([], 2**53),
                             ([dict(self.listing, id=f"e-{i}") for i in range(51)], 1)]:
            with self.assertRaises(ValueError):
                feed.build(entries, rev)

    def test_limit_is_on_encoded_bytes_and_one_language_is_enough(self):
        entry = dict(self.listing, description={"es": "Servidor local"})
        self.assertLess(len(feed.serialize(feed.build([entry], 1)).encode("utf-8")), 65536)
        with self.assertRaises(ValueError):
            feed.serialize({"text": "é" * 33000})

    def test_rejects_an_article_outside_the_blog(self):
        with tempfile.TemporaryDirectory() as folder:
            xml = Path(folder) / "feed.xml"
            source = (feed.SITE / "blog/feed.xml").read_text(encoding="utf-8")
            for host in ("anvil.neorgon.com", "anvil.neorgon.org"):
                xml.write_text(source.replace(host, "other.example"), encoding="utf-8")
                with self.subTest(host=host), self.assertRaises(ValueError):
                    feed.read_posts(xml, "en")


if __name__ == "__main__":
    unittest.main()
