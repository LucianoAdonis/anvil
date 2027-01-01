// GitHub Pages serves the same build to the new site and to installed readers.
// Keep its domain in place. Existing desktop releases refuse HTTP redirects.
const pages = "https://anvil.neorgon.com";
const site = "https://anvil.neorgon.org";

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const { method } = request;
    if (method !== "GET" && method !== "HEAD") {
      return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
    }

    // Request public files from one fixed origin. No cookies, credentials, or
    // visitor query strings. Card fragments stay entirely inside the browser.
    const headers = new Headers();
    for (const name of ["If-None-Match", "If-Modified-Since", "Range", "If-Range"]) {
      if (request.headers.has(name)) headers.set(name, request.headers.get(name));
    }
    const source = pages + url.pathname;
    const file = await fetch(source, { method, headers, redirect: "manual" });

    // Pages adds a trailing slash for directories. Keep visitors on .org when
    // that happens and preserve their query, including simulator parameters.
    if ([301, 302, 303, 307, 308].includes(file.status)) {
      const location = file.headers.get("Location");
      const next = location && new URL(location, source);
      if (!next || next.origin !== pages || next.pathname === url.pathname) {
        return new Response("Unexpected site redirect", { status: 502 });
      }
      return Response.redirect(site + next.pathname + url.search, file.status);
    }

    // In particular, preserve 304s and the validators paired with the feed.
    const out = new Headers();
    for (const name of [
      "Content-Type", "Content-Disposition", "Content-Range", "Accept-Ranges",
      "Cache-Control", "Last-Modified", "ETag", "Access-Control-Allow-Origin",
    ]) {
      if (file.headers.has(name)) out.set(name, file.headers.get(name));
    }
    out.set("X-Content-Type-Options", "nosniff");
    if (url.pathname === "/feed/v1.json") out.set("Cache-Control", "no-cache");
    return new Response(file.body, { status: file.status, headers: out });
  },
};
