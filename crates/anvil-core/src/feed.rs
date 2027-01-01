//! Read-only editorial content. Never pass these entries to detection, installation,
//! launch, or the updater. Only refresh() contacts the network, on an explicit click.

use crate::{Error, Result, store::write_atomic};
use chrono::{Datelike, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::io::Read;
use std::path::Path;
use std::time::Duration;

const URL: &str = "https://anvil.neorgon.org/feed/v1.json";
const BUNDLE: &[u8] = include_bytes!("../../../data/feed.json");
const CACHE: &str = "hub/feed-v1.json";
const LIMIT: usize = 64 * 1024;
const PLATFORMS: &[&str] = &[
    "macos-arm64",
    "macos-x64",
    "windows-x64",
    "linux-x64",
    "linux-arm64",
];
type Translations = BTreeMap<String, String>;

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Snapshot {
    schema: u8,
    revision: u64,
    items: Vec<Item>,
}

/// One atomic file keeps the server's validator paired with the right content.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Cache {
    etag: Option<String>,
    feed: Snapshot,
}

fn valid_tag(tag: &str) -> bool {
    let quoted = tag.strip_prefix("W/").unwrap_or(tag);
    tag.len() <= 128
        && quoted
            .strip_prefix('"')
            .and_then(|s| s.strip_suffix('"'))
            .is_some_and(|s| s.bytes().all(|b| b.is_ascii_graphic() && b != b'"'))
}

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
enum Item {
    Article {
        id: String,
        published: String,
        title: Translations,
    },
    News {
        id: String,
        published: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        expires: Option<String>,
        title: Translations,
        body: Translations,
    },
    Engine {
        id: String,
        name: String,
        published: String,
        expires: String,
        repo: String,
        platforms: Vec<String>,
        description: Translations,
    },
}

/// Revision zero identifies bundled content. The platform stays on this device.
#[derive(Serialize)]
pub struct FeedView {
    revision: u64,
    platform: String,
    items: Vec<Item>,
}

fn plain(value: &str, limit: usize) -> bool {
    !value.is_empty() && value.trim() == value && value.chars().count() <= limit
        && !value.contains("://") && !value.chars().any(|c| c.is_control()
            || matches!(c, '<' | '>' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}'))
}

fn translated(values: &Translations, limit: usize) -> bool {
    !values.is_empty()
        && values
            .iter()
            .all(|(lang, text)| matches!(lang.as_str(), "en" | "es") && plain(text, limit))
}

fn repository(value: &str) -> bool {
    let Some((owner, name)) = value.split_once('/') else {
        return false;
    };
    let valid = |part: &str, extra: &str| {
        part.starts_with(|c: char| c.is_ascii_alphanumeric())
            && part
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || extra.contains(c))
    };
    owner.len() <= 39
        && name.len() <= 100
        && valid(owner, "-")
        && valid(name, "._-")
        && !name.contains("..")
        && !name.to_ascii_lowercase().ends_with(".git")
}

fn day(value: &str) -> Result<NaiveDate> {
    value
        .parse::<NaiveDate>()
        .ok()
        .filter(|d| d.year() > 0 && d.to_string() == value && value.len() == 10)
        .ok_or_else(|| Error::Invalid("Invalid feed date".into()))
}

impl Item {
    fn dates(&self) -> (&str, Option<&str>) {
        match self {
            Self::Article { published, .. } => (published, None),
            Self::News {
                published, expires, ..
            } => (published, expires.as_deref()),
            Self::Engine {
                published, expires, ..
            } => (published, Some(expires)),
        }
    }

    fn validate(&self) -> Result<(&'static str, &str)> {
        let (published, expires) = self.dates();
        let published = day(published)?;
        let lifetime = expires
            .map(day)
            .transpose()?
            .map(|end| (end - published).num_days());
        let (kind, id, valid) = match self {
            Self::Article { id, title, .. } => ("article", id, translated(title, 180)),
            Self::News {
                id, title, body, ..
            } => (
                "news",
                id,
                translated(title, 180) && translated(body, 360) && title.keys().eq(body.keys()),
            ),
            Self::Engine {
                id,
                name,
                repo,
                platforms,
                description,
                ..
            } => (
                "engine",
                id,
                lifetime.is_some_and(|days| days <= 90)
                    && repository(repo)
                    && plain(name, 60)
                    && translated(description, 240)
                    && !platforms.is_empty()
                    && platforms.len() <= PLATFORMS.len()
                    && platforms.iter().enumerate().all(|(i, p)| {
                        PLATFORMS.contains(&p.as_str()) && !platforms[..i].contains(p)
                    }),
            ),
        };
        let slug = id.len() <= if kind == "article" { 96 } else { 64 }
            && id.split('-').all(|s| {
                !s.is_empty()
                    && s.bytes()
                        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
            });
        if !valid || !slug || lifetime.is_some_and(|days| days <= 0) {
            return Err(Error::Invalid("Invalid feed entry".into()));
        }
        Ok((kind, id))
    }
}

impl Snapshot {
    fn validate(self) -> Result<Self> {
        let mut seen = HashSet::new();
        let mut articles = 0;
        for item in &self.items {
            let key = item.validate()?;
            if !seen.insert(key) {
                return Err(Error::Invalid("Duplicate feed entry".into()));
            }
            if key.0 == "article" {
                articles += 1;
            }
        }
        if articles > 12 || self.items.len() - articles > 50 {
            return Err(Error::Invalid("Too many feed entries".into()));
        }
        Ok(self)
    }

    fn published(self) -> Result<Self> {
        if self.schema != 1 || !(1..(1 << 53)).contains(&self.revision) {
            return Err(Error::Invalid("Unsupported feed version".into()));
        }
        self.validate()
    }

    fn view(mut self, today: NaiveDate) -> FeedView {
        let today = today.to_string();
        self.items.retain(|item| {
            let (start, end) = item.dates();
            start <= today.as_str() && end.is_none_or(|d| today.as_str() < d)
        });
        self.items.sort_by(|a, b| b.dates().0.cmp(a.dates().0));
        let arch = match std::env::consts::ARCH {
            "aarch64" => "arm64",
            "x86_64" => "x64",
            other => other,
        };
        FeedView {
            revision: self.revision,
            platform: format!("{}-{arch}", std::env::consts::OS),
            items: self.items,
        }
    }
}

fn parse(bytes: &[u8]) -> Result<Snapshot> {
    if bytes.len() > LIMIT {
        return Err(Error::Invalid("Feed exceeds 64 KiB".into()));
    }
    serde_json::from_slice::<Snapshot>(bytes)?.published()
}

fn cached(home: &Path) -> Option<Cache> {
    const CACHE_LIMIT: usize = LIMIT + 512;
    let mut bytes = Vec::new();
    std::fs::File::open(home.join(CACHE))
        .ok()?
        .take(CACHE_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() > CACHE_LIMIT {
        return None;
    }
    let cache: Cache = serde_json::from_slice(&bytes).ok()?;
    Some(Cache {
        etag: cache.etag.filter(|tag| valid_tag(tag)),
        feed: cache.feed.published().ok()?,
    })
}

/// Opening Home or Engines only reads local data. Even an empty published
/// snapshot takes precedence over the bundle, so withdrawn items stay gone.
pub fn read(home: &Path) -> Result<FeedView> {
    let feed = match cached(home) {
        Some(cache) => cache.feed,
        None => Snapshot {
            schema: 1,
            revision: 0,
            items: serde_json::from_slice(BUNDLE)?,
        }
        .validate()?,
    };
    Ok(feed.view(Utc::now().date_naive()))
}

fn accept(home: &Path, bytes: &[u8], etag: Option<&str>) -> Result<Snapshot> {
    let feed = parse(bytes)?;
    let etag = etag.filter(|tag| valid_tag(tag)).map(str::to_owned);
    if let Some(previous) = cached(home) {
        if previous.feed == feed && previous.etag == etag {
            return Ok(feed);
        }
        if previous.feed.revision >= feed.revision && previous.feed != feed {
            return Err(Error::Invalid(
                "Feed revision is stale or conflicting".into(),
            ));
        }
    }
    let path = home.join(CACHE);
    std::fs::create_dir_all(home.join("hub"))?;
    let cache = Cache { feed, etag };
    write_atomic(&path, &serde_json::to_vec(&cache)?)?;
    Ok(cache.feed)
}

pub async fn refresh(home: &Path) -> Result<FeedView> {
    // A second page can open while a refresh is in flight.
    static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = LOCK.lock().await;
    let mut request = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("Anvil")
        .build()?
        .get(URL);
    let previous = cached(home).filter(|cache| cache.etag.is_some());
    if let Some(tag) = previous.as_ref().and_then(|c| c.etag.as_ref()) {
        request = request.header(reqwest::header::IF_NONE_MATCH, tag);
    }
    let mut response = request.send().await?;
    if response.status() == reqwest::StatusCode::NOT_MODIFIED
        && let Some(cache) = previous
    {
        return Ok(cache.feed.view(Utc::now().date_naive()));
    }
    if response.status() != reqwest::StatusCode::OK {
        return Err(Error::Http(format!("Feed returned {}", response.status())));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        if bytes.len() + chunk.len() > LIMIT {
            return Err(Error::Invalid("Feed exceeds 64 KiB".into()));
        }
        bytes.extend_from_slice(&chunk);
    }
    let tag = response
        .headers()
        .get(reqwest::header::ETAG)
        .and_then(|h| h.to_str().ok());
    Ok(accept(home, &bytes, tag)?.view(Utc::now().date_naive()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn listing() -> Value {
        json!({"kind":"engine","id":"sample","name":"Sample","repo":"team/Sample.cpp",
               "published":"2026-12-26","expires":"2027-03-26","platforms":["macos-arm64"],
               "description":{"es":"Servidor local"}})
    }

    fn snapshot(items: Value, revision: u64) -> Vec<u8> {
        serde_json::to_vec(&json!({"schema":1,"revision":revision,"items":items})).unwrap()
    }

    #[test]
    fn published_snapshot_round_trips_through_the_desktop_cache() {
        // Linux CI supplies the exact output of scripts/site_feed.py. A local
        // cargo test uses the editorial entries without requiring Python.
        let bytes = match std::env::var_os("ANVIL_TEST_FEED") {
            Some(path) => std::fs::read(path).unwrap(),
            None => snapshot(serde_json::from_slice(BUNDLE).unwrap(), 42),
        };
        let dir = tempfile::tempdir().unwrap();
        let expected = parse(&bytes).unwrap();
        accept(dir.path(), &bytes, None).unwrap();
        assert!(cached(dir.path()).unwrap().feed == expected);
        assert_eq!(read(dir.path()).unwrap().revision, expected.revision);
    }

    #[test]
    fn local_only_bundle_and_corrupt_cache_fallback() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(read(dir.path()).unwrap().revision, 0);
        assert!(!dir.path().join(CACHE).exists());
        std::fs::create_dir(dir.path().join("hub")).unwrap();
        std::fs::write(dir.path().join(CACHE), [b' '; LIMIT + 1024]).unwrap();
        assert_eq!(read(dir.path()).unwrap().revision, 0);
        accept(dir.path(), &snapshot(json!([]), 1), None).unwrap();
        assert!(read(dir.path()).unwrap().items.is_empty());
    }

    #[test]
    fn only_reuses_a_bounded_quoted_etag_with_valid_content() {
        let dir = tempfile::tempdir().unwrap();
        let body = snapshot(json!([]), 1);
        for tag in ["\"rev-10\"", "W/\"rev-10\""] {
            accept(dir.path(), &body, Some(tag)).unwrap();
            assert_eq!(cached(dir.path()).unwrap().etag.as_deref(), Some(tag));
        }
        for bad in [
            "*",
            "abc",
            "\"tag\r\n\"",
            &format!("\"{}\"", "x".repeat(128)),
        ] {
            accept(dir.path(), &body, Some(bad)).unwrap();
            assert!(cached(dir.path()).unwrap().etag.is_none());
        }
    }

    #[test]
    fn hides_future_and_expired_items_even_offline() {
        let bytes = snapshot(
            json!([listing(),
                {"kind":"news","id":"notice","published":"2026-12-25","expires":"2026-12-27",
                 "title":{"en":"Title"},"body":{"en":"Message"}},
                {"kind":"article","id":"slug","published":"2026-12-10","title":{"es":"Artículo"}}
            ]),
            1,
        );
        let view = |date| parse(&bytes).unwrap().view(day(date).unwrap());
        assert_eq!(view("2026-12-24").items.len(), 1);
        assert_eq!(view("2026-12-25").items.len(), 2);
        let active = view("2026-12-26");
        assert_eq!(active.items.len(), 3);
        assert!(matches!(active.items[0], Item::Engine { .. }));
        assert_eq!(view("2026-12-27").items.len(), 2);
        assert_eq!(view("2027-03-26").items.len(), 1);
    }

    #[test]
    fn rejects_unsafe_or_unrecognized_entries() {
        for (field, value) in [
            ("repo", json!("org/project/releases")),
            ("repo", json!("org/../bad")),
            ("repo", json!("foo/bar?query")),
            ("repo", json!("https://example.org")),
            ("command", json!("example")),
            ("url", json!("https://example.org")),
            ("id", json!("../path")),
            ("platforms", json!(["other"])),
            ("platforms", json!(["macos-arm64", "macos-arm64"])),
            ("name", json!("<b>Test")),
            ("description", json!({"en":"a\nb"})),
            ("description", json!({"fr":"Test"})),
            ("expires", json!("2027-03-27")),
            ("published", json!("2026-02-29")),
            ("published", json!("2026-2-1")),
            ("name", json!("a".repeat(61))),
        ] {
            let mut bad = listing();
            bad[field] = value;
            assert!(parse(&snapshot(json!([bad]), 1)).is_err(), "{field}");
        }
        assert!(parse(&snapshot(json!([listing(), listing()]), 1)).is_err());
        assert!(parse(&snapshot(json!([{"kind":"article","id":"a/b","published":"2026-10-01","title":{"en":"Test"}}]), 1)).is_err());
        assert!(parse(&snapshot(json!([{"kind":"news","id":"abc","published":"2026-10-01","title":{"en":"Test"},"body":{"es":"Texto"}}]), 1)).is_err());
    }

    #[test]
    fn validates_before_replacing_last_good_snapshot() {
        let dir = tempfile::tempdir().unwrap();
        let good = snapshot(json!([listing()]), 7);
        for _ in 0..2 {
            accept(dir.path(), &good, Some("\"good\"")).unwrap();
        }
        let saved = std::fs::read(dir.path().join(CACHE)).unwrap();
        for bad in [
            snapshot(json!([]), 0),
            snapshot(json!([]), 6),
            snapshot(json!([]), 7),
            snapshot(json!([]), 1 << 53),
            snapshot(json!([{"kind":"install"}]), 8),
            br#"{"schema":2,"revision":8,"items":[]}"#.to_vec(),
            [snapshot(json!([]), 8), vec![b' '; LIMIT]].concat(),
        ] {
            assert!(accept(dir.path(), &bad, None).is_err());
            assert_eq!(std::fs::read(dir.path().join(CACHE)).unwrap(), saved);
        }
        accept(dir.path(), &snapshot(json!([]), 8), None).unwrap();
        assert_eq!(read(dir.path()).unwrap().revision, 8);
    }
}
