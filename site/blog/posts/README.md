# Blog posts

Each post is one file here: `<yyyy-mm-dd>-<name>.<en|es>.html`, a `---` header (slug, title, description, date, optional updated and tags), then plain HTML. The English and Spanish copies share a slug.

After adding or editing a post, run `python scripts/site-blog.py` and commit what it writes (site/blog/, site/es/blog/, site/sitemap.xml). The pages workflow runs `--check` and refuses to deploy a stale blog. The full format, including `<!-- bars -->` charts, is in the header of scripts/site-blog.py.

This folder is not published.
