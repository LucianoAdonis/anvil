"""Build the public feed and both landing pages from local files. See docs/FEED.md."""

import argparse
from datetime import date
from html import escape
import json
from pathlib import Path
import re
from xml.etree import ElementTree


HERE = Path(__file__).resolve().parent
SITE = HERE.parent / "site"
SOURCE = HERE.parent / "data/feed.json"
SLUG = r"[a-z0-9]+(?:-[a-z0-9]+)*"
ATOM = "{http://www.w3.org/2005/Atom}"
PLATFORMS = {
    "windows-x64": "Windows x64", "macos-arm64": "Mac (Apple Silicon)",
    "macos-x64": "Mac (Intel)", "linux-x64": "Linux x64", "linux-arm64": "Linux ARM64",
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_source():
    def unique_keys(pairs):
        obj = {}
        for key, value in pairs:
            require(key not in obj, f"Duplicate JSON key: {key}")
            obj[key] = value
        return obj
    return json.loads(SOURCE.read_text(encoding="utf-8"), object_pairs_hook=unique_keys)


def day(value):
    require(isinstance(value, str) and re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value),
            "Expected YYYY-MM-DD")
    return date.fromisoformat(value)


def plain(text, limit):
    require(isinstance(text, str) and 0 < len(text) <= limit and text == text.strip()
            and text.isprintable() and not re.search(r"[<>]|://", text), "Expected short plain text")
    return text


def read_posts(path, lang):
    """Extract only editorial metadata from the two trusted, locally generated Atom files."""
    # Article identifiers stay stable across site moves. Only the link changes.
    path_prefix = "/es/blog/" if lang == "es" else "/blog/"
    prefix = "https://anvil.neorgon.com" + path_prefix
    posts = {}
    for node in ElementTree.parse(path).findall(ATOM + "entry"):
        href = node.findtext(ATOM + "id", "")
        match = re.fullmatch(re.escape(prefix) + f"({SLUG})/", href)
        require(match and len(match[1]) <= 96, "Noncanonical article ID")
        slug = match[1]
        link = node.find(ATOM + "link")
        require(link is not None and link.get("href") == f"https://anvil.neorgon.org{path_prefix}{slug}/",
                "Noncanonical article link")
        require(slug not in posts, "Duplicate article slug")
        published = day(node.findtext(ATOM + "published", "").split("T")[0])
        posts[slug] = (published.isoformat(), plain(node.findtext(ATOM + "title"), 180))
    return posts


def translations(values, limit):
    require(isinstance(values, dict) and values and set(values) <= {"en", "es"},
            "Expected English or Spanish text")
    for text in values.values():
        plain(text, limit)


def check_entry(row):
    require(isinstance(row, dict), "Expected an object")
    common = {"kind", "id", "published"}
    require(common <= set(row) and re.fullmatch(SLUG, plain(row["id"], 64)), "Invalid entry ID")
    published = day(row["published"])
    if row["kind"] == "news":
        required = common | {"title", "body"}
        require(required <= set(row) <= required | {"expires"}, "Unexpected or missing news fields")
        if "expires" in row:
            require(day(row["expires"]) > published, "News must expire after publication")
        translations(row["title"], 180)
        translations(row["body"], 360)
        require(row["title"].keys() == row["body"].keys(), "Translate title and body together")
    else:
        require(row["kind"] == "engine" and set(row) == common | {
            "name", "repo", "platforms", "expires", "description"
        }, "Expected an engine listing with only documented fields")
        plain(row["name"], 60)
        repo = plain(row["repo"], 140)
        require(re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9-]{0,38}/[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}", repo)
                and ".." not in repo and not repo.lower().endswith(".git"), "Expected GitHub owner/repo")
        platforms = row["platforms"]
        require(isinstance(platforms, list) and platforms and
                all(isinstance(p, str) and p in PLATFORMS for p in platforms) and
                len(platforms) == len(set(platforms)), "Invalid platform list")
        require(0 < (day(row["expires"]) - published).days <= 90, "Review listings within 90 days")
        translations(row["description"], 240)


def build(listings, revision):
    """Return a bounded, versioned snapshot. A missing translation falls back to the available one."""
    require(type(revision) is int and 1 <= revision < 2**53, "Expected a positive revision")
    require(isinstance(listings, list) and len(listings) <= 50, "At most 50 listings")
    posts = {}
    for lang, path in [("en", SITE / "blog/feed.xml"), ("es", SITE / "es/blog/feed.xml")]:
        for slug, (published, title) in read_posts(path, lang).items():
            item = posts.setdefault(slug, dict(kind="article", id=slug, published=published, title={}))
            item["title"][lang] = title
            item["published"] = min(item["published"], published)
    items = sorted(posts.values(), key=lambda p: (p["published"], p["id"]), reverse=True)[:12]
    seen = set()
    for index, row in enumerate(listings, start=1):
        try:
            check_entry(row)
        except ValueError as exc:
            raise ValueError(f"data/feed.json entry {index}: {exc}") from exc
        key = (row["kind"], row["id"])
        require(key not in seen, f"Duplicate entry {key}")
        seen.add(key)
        items.append(row)
    items.sort(key=lambda item: (item["published"], item["kind"], item["id"]), reverse=True)
    return dict(schema=1, revision=revision, items=items)


def serialize(snapshot):
    body = json.dumps(snapshot, indent=2, ensure_ascii=False) + "\n"
    require(len(body.encode("utf-8")) <= 65536, "Snapshot exceeds 64 KiB")
    return body


def render_item(row, lang):
    """Keep links on the blog and GitHub. Editorial content is always escaped text."""
    published = row["published"]
    expires = row.get("expires", "")
    kind = row["kind"]
    labels = ({"news": "Novedad", "article": "Blog", "engine": "Motor"} if lang == "es" else
              {"news": "News", "article": "Blog", "engine": "Engine"})
    values = row["description" if kind == "engine" else "title"]
    actual = lang if lang in values else next(iter(values))
    text = escape(values[actual])
    if kind == "engine":
        platforms = " · ".join(PLATFORMS[p] for p in row["platforms"])
        title = f'<a href="https://github.com/{row["repo"]}">{escape(row["name"])} ↗</a>'
        body = f'<p>{text}</p><small>{platforms}</small>'
    elif kind == "article":
        prefix = "/es" if actual == "es" else ""
        title = f'<a href="{prefix}/blog/{row["id"]}/">{text}</a>'
        body = ""
    else:
        title = text
        body = f'<p>{escape(row["body"][actual])}</p>'
    return (f'<li data-published="{published}" data-expires="{expires}" hidden>'
            f'<small>{labels[kind]} · <time datetime="{published}">{published}</time></small>'
            f'<div lang="{actual}"><h4>{title}</h4>{body}</div></li>')


def publish(out, snapshot):
    """Only touch staging. Each page and the desktop endpoint use the same snapshot."""
    require(out.resolve() != SITE.resolve(), "Use a staging directory outside site/")
    payload = serialize(snapshot)
    for lang, relative in [("en", "index.html"), ("es", "es/index.html")]:
        page = (SITE / relative).read_text(encoding="utf-8")
        for group in ("news", "engines"):
            marker = f"<!-- feed:{group} -->"
            require(page.count(marker) == 1, f"Missing {marker} in {relative}")
            rows = [render_item(row, lang) for row in snapshot["items"]
                    if (row["kind"] == "engine") == (group == "engines")]
            page = page.replace(marker, "\n".join(rows))
        (out / relative).parent.mkdir(parents=True, exist_ok=True)
        (out / relative).write_text(page, encoding="utf-8")
    (out / "feed").mkdir(parents=True, exist_ok=True)
    (out / "feed/v1.json").write_text(payload, encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--revision", required=True, type=int)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    publish(args.out, build(read_source(), args.revision))
