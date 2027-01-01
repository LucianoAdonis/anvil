import { getLang, t } from "../lib/i18n";
import { useEffect, useState } from "react";
import { api, type FeedItem, type FeedLanguage, type FeedView } from "../lib/api";
import { useGoTo } from "../lib/nav";
import { Badge, Button, Icon, Notice, Section } from "./ui";

const PLATFORMS: Record<string, string> = {
  "macos-arm64": "Mac (Apple Silicon)", "macos-x64": "Mac (Intel)",
  "windows-x64": "Windows x64", "linux-x64": "Linux x64", "linux-arm64": "Linux ARM64",
};
const LANGUAGE = "anvil-feed-language";
const HIDDEN = "anvil-feed-hidden";
const itemKey = (item: FeedItem) => item.kind + ":" + item.id;

function hiddenItems(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(HIDDEN) ?? "[]");
    if (Array.isArray(ids)) return ids.filter((id) => typeof id === "string").slice(-200);
  } catch { /* Use an empty list if the preference is missing or corrupt. */ }
  return [];
}

function preferredLanguage(): FeedLanguage {
  try {
    const saved = localStorage.getItem(LANGUAGE);
    if (saved === "en" || saved === "es") return saved;
  } catch { /* Storage may be disabled. */ }
  return getLang();
}

function FeedRow({ item, language, open, hide }: {
  item: FeedItem; language: FeedLanguage; open: (url: string) => void; hide: () => void;
}) {
  const text = item.kind === "engine" ? item.description : item.title;
  const lang = text[language] ? language : text.en ? "en" : "es";
  const title = item.kind === "engine" ? item.name : item.title[lang];
  const body = item.kind === "engine" ? item.description[lang] : item.kind === "news" ? item.body[lang] : null;
  const url = item.kind === "engine" ? "https://github.com/" + item.repo
    : item.kind === "article" ? "https://anvil.neorgon.org/" + (lang === "es" ? "es/" : "") + "blog/" + item.id + "/" : null;
  return (
    <li>
      <div className="feed-meta">
        <Badge>{item.kind === "engine" ? t("Listed engine") : item.kind === "article" ? t("Blog") : t("News")}</Badge>
        <time className="small subtle" dateTime={item.published}>
          {new Date(item.published).toLocaleDateString(language === "es" ? "es-CL" : "en-GB", {
            timeZone: "UTC", day: "numeric", month: "short", year: "numeric",
          })}
        </time>
      </div>
      <div className="feed-copy">
        {url ? (
          <button type="button" className="link-button" lang={lang} title={url} onClick={() => open(url)}>
            {title} <Icon name="external" size={13} />
          </button>
        ) : <strong lang={lang}>{title}</strong>}
        {body && <p lang={lang} className="muted">{body}</p>}
        {item.kind === "engine" && (
          <div className="small subtle">
            {t("{p} · GitHub / {repo} · Untested in Anvil", { p: item.platforms.map((p) => PLATFORMS[p] ?? p).join(" · "), repo: item.repo })}
          </div>
        )}
      </div>
      <Button size="sm" variant="ghost" icon="x" aria-label={t("Hide {title}", { title: title ?? "" })} title={t("Hide this entry")} onClick={hide} />
    </li>
  );
}

// A switch between Home and Engines during a request should pick up its result.
// Keep only the pending promise here. Rust owns the cache and rechecks dates.
let refreshing: Promise<FeedView> | undefined;

/** The two pages read the same local snapshot. Only the refresh button goes online. */
export default function AnvilFeed({ enginesOnly = false }: { enginesOnly?: boolean }) {
  const goTo = useGoTo();
  const [feed, setFeed] = useState<FeedView | null>(null);
  const [language, setLanguage] = useState(preferredLanguage);
  const [hidden, setHidden] = useState(hiddenItems);
  const [allPlatforms, setAllPlatforms] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(true);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    const initial = refreshing?.catch(() => api.feedRead()) ?? api.feedRead();
    initial.then((local) => {
      if (active) setFeed(local);
    }).catch(() => {
      if (active) setError(t("Could not read the local feed."));
    }).finally(() => {
      if (active) setBusy(false);
    });
    return () => { active = false; };
  }, []);

  async function refresh() {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      refreshing ??= api.feedRefresh().finally(() => { refreshing = undefined; });
      const next = await refreshing;
      setFeed(next);
      setStatus(next.revision === feed?.revision ? t("Up to date") : t("Feed updated"));
    } catch {
      setError(feed ? t("Could not refresh the feed. Showing the saved copy.") : t("Could not refresh the feed."));
    } finally {
      setBusy(false);
    }
  }

  function switchLanguage() {
    const next = language === "en" ? "es" : "en";
    setLanguage(next);
    try { localStorage.setItem(LANGUAGE, next); } catch { /* Use this choice for this page. */ }
  }

  const items = feed?.items ?? [];
  const platform = feed?.platform ?? "";
  const other = items.some((item) => item.kind === "engine" && !item.platforms.includes(platform));
  const matching = items.filter((item) => item.kind === "engine" ? allPlatforms || item.platforms.includes(platform) : !enginesOnly);
  const visible = matching.filter((item) => !hidden.includes(itemKey(item)));
  const hiddenCount = matching.length - visible.length;
  const open = (url: string) => void api.openFeedLink(url).catch(() => setError(t("Could not open the link in your browser.")));

  function remember(ids: string[]) {
    const recent = ids.slice(-200);
    setHidden(recent);
    try { localStorage.setItem(HIDDEN, JSON.stringify(recent)); } catch { /* Keep this page's state. */ }
  }

  return (
    <Section
      title={enginesOnly ? t("Engine listings") : t("From Anvil")}
      hint={<span role="status">{status || (feed ? feed.revision ? t("Saved on this device") : t("Included with Anvil") : "")}</span>}
      actions={<>
        <Button size="sm" variant="ghost" onClick={switchLanguage} title={t("Change feed language")}>
          {language === "en" ? "Español" : "English"}
        </Button>
        <Button size="sm" icon="refresh" loading={busy} onClick={() => void refresh()} title={t("Check anvil.neorgon.org for news and engine listings")}>
          {t("Refresh feed")}
        </Button>
      </>}
    >
      {error && <Notice tone="error">{error}</Notice>}
      {visible.length > 0 ? (
        <ul className="anvil-feed">
          {(expanded ? visible : visible.slice(0, 3)).map((item) => (
            <FeedRow key={itemKey(item)} item={item} language={language} open={open}
              hide={() => remember([...hidden, itemKey(item)])} />
          ))}
        </ul>
      ) : feed && hiddenCount === 0 && (
        <p className="muted">{enginesOnly ? t("No current listings for this system.") : t("No current news or listings.")}</p>
      )}
      <div className="row small muted">
        {visible.length > 3 && (
          <button type="button" className="link-button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? t("Show less") : t("Show all ({count})", { count: visible.length })}
          </button>
        )}
        {hiddenCount > 0 && (
          <button type="button" className="link-button" onClick={() => remember(hidden.filter((id) => !matching.some((item) => itemKey(item) === id)))}>
            {t("Restore hidden ({hiddenCount})", { hiddenCount })}
          </button>
        )}
        {enginesOnly && other && (
          <button type="button" className="link-button" aria-pressed={allPlatforms} onClick={() => setAllPlatforms(!allPlatforms)}>
            {allPlatforms ? t("This system only") : t("All platforms")}
          </button>
        )}
        {enginesOnly && visible.length > 0 && (
          <span>{t("Already running an OpenAI-compatible server? Add it in")}{" "}
            <button type="button" className="link-button" onClick={() => goTo("settings", "engines")}>{t("Settings → Extra servers")}</button>.
          </span>
        )}
      </div>
    </Section>
  );
}
