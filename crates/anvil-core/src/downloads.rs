//! The download queue: several files at once, pause and resume, persisted in
//! `<Anvil home>/downloads.json` so downloads continue after a restart, parallel ranged
//! connections for big files, and a disk-space check before anything is written.
//!
//! The queue itself is plain data with pure transitions (tested here); the desktop app runs the
//! transfers (`download_chunked` here, or `hf::download` for one stream) and saves the queue.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

use crate::hardware::Disk;
use crate::{Error, Result};

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DownloadState {
    Queued,
    Running,
    Paused,
    Done,
    Failed,
    Cancelled,
}

impl DownloadState {
    pub fn is_finished(self) -> bool {
        matches!(self, DownloadState::Done | DownloadState::Failed | DownloadState::Cancelled)
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct DownloadItem {
    pub id: String,
    /// Hugging Face `publisher/repo`.
    pub repo: String,
    /// Path of the file inside the repo.
    pub path: String,
    /// Where it goes on disk (inside the Anvil library).
    pub dest: String,
    pub sha256: Option<String>,
    /// Expected size in bytes (0 when unknown).
    pub total: u64,
    pub downloaded: u64,
    pub state: DownloadState,
    pub error: Option<String>,
    pub added_at: String,
    pub finished_at: Option<String>,
    /// Bytes per second over the last few seconds (0 when not running).
    #[serde(default)]
    pub speed_bps: f64,
    /// Seconds left at the current speed.
    #[serde(default)]
    pub eta_s: Option<f64>,
    /// Parallel connections in use (1 for a single stream).
    #[serde(default)]
    pub connections: u32,
    /// A passing note while it runs, such as an automatic retry after a lost connection.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notice: Option<String>,
    /// The repo commit the download is pinned to (set when it first starts), so a resume after
    /// a re-upload cannot mix two versions in one file.
    #[serde(default)]
    pub revision: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct DownloadQueue {
    pub items: Vec<DownloadItem>,
    /// Files downloaded at the same time.
    #[serde(default = "default_max_active")]
    pub max_active: usize,
}

fn default_max_active() -> usize {
    2
}

impl Default for DownloadQueue {
    fn default() -> Self {
        DownloadQueue { items: vec![], max_active: default_max_active() }
    }
}

impl DownloadQueue {
    /// Load the saved queue. A missing file is an empty queue. Downloads that were running
    /// when Anvil closed are queued again (they resume from their partial file).
    pub fn load(path: &Path) -> Result<DownloadQueue> {
        let mut q: DownloadQueue = match std::fs::read_to_string(path) {
            Ok(t) => serde_json::from_str(&t)?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(DownloadQueue::default()),
            Err(e) => return Err(e.into()),
        };
        for i in q.items.iter_mut() {
            if i.state == DownloadState::Running {
                i.state = DownloadState::Queued;
            }
            i.speed_bps = 0.0;
            i.eta_s = None;
            i.connections = 0;
            i.notice = None;
        }
        Ok(q)
    }

    pub fn save(&self, path: &Path) -> Result<()> {
        crate::store::write_atomic(path, serde_json::to_string_pretty(self)?.as_bytes())
    }

    pub fn get(&self, id: &str) -> Option<&DownloadItem> {
        self.items.iter().find(|i| i.id == id)
    }

    pub fn get_mut(&mut self, id: &str) -> Option<&mut DownloadItem> {
        self.items.iter_mut().find(|i| i.id == id)
    }

    fn get_or_err(&mut self, id: &str) -> Result<&mut DownloadItem> {
        self.get_mut(id).ok_or_else(|| Error::Invalid(format!("no download {id}")))
    }

    /// Add a download. Refuses a second unfinished download to the same file.
    pub fn enqueue(&mut self, item: DownloadItem) -> Result<()> {
        if self.items.iter().any(|i| !i.state.is_finished() && same_path(&i.dest, &item.dest)) {
            return Err(Error::Invalid(format!("{} is already in the download queue", item.path)));
        }
        // A finished entry for the same file is replaced by the new one.
        self.items.retain(|i| !same_path(&i.dest, &item.dest));
        self.items.push(item);
        Ok(())
    }

    /// A benchmark started: every queued download says why it waits (`BENCH_HOLD_NOTICE`).
    pub fn mark_held(&mut self) {
        for i in self.items.iter_mut().filter(|i| i.state == DownloadState::Queued) {
            i.notice = Some(BENCH_HOLD_NOTICE.into());
        }
    }

    /// A download stopped for a benchmark goes back to the queue (not Paused: it starts again
    /// on its own after the run, also after a restart) and says why it waits.
    pub fn requeue_held(&mut self, id: &str) {
        if let Some(i) = self.get_mut(id)
            && !i.state.is_finished()
        {
            i.state = DownloadState::Queued;
            i.speed_bps = 0.0;
            i.eta_s = None;
            i.connections = 0;
            i.notice = Some(BENCH_HOLD_NOTICE.into());
        }
    }

    /// The benchmark ended: drop the waiting notes (the downloads start again with `pump`).
    pub fn clear_held(&mut self) {
        for i in self.items.iter_mut().filter(|i| i.notice.as_deref() == Some(BENCH_HOLD_NOTICE)) {
            i.notice = None;
        }
    }

    /// Queued downloads to start now, oldest first, up to `max_active` running at once.
    pub fn next_to_start(&self) -> Vec<String> {
        let running = self.items.iter().filter(|i| i.state == DownloadState::Running).count();
        let free = self.max_active.max(1).saturating_sub(running);
        self.items.iter().filter(|i| i.state == DownloadState::Queued).take(free).map(|i| i.id.clone()).collect()
    }

    /// Pause a queued or running download (the partial file is kept).
    pub fn pause(&mut self, id: &str) -> Result<()> {
        let i = self.get_or_err(id)?;
        if matches!(i.state, DownloadState::Queued | DownloadState::Running) {
            i.state = DownloadState::Paused;
            i.speed_bps = 0.0;
            i.eta_s = None;
        }
        Ok(())
    }

    /// Queue a paused or failed download again; it resumes from its partial file.
    pub fn resume(&mut self, id: &str) -> Result<()> {
        let i = self.get_or_err(id)?;
        if matches!(i.state, DownloadState::Paused | DownloadState::Failed) {
            i.state = DownloadState::Queued;
            i.error = None;
        }
        Ok(())
    }

    /// Cancel a download that has not completed (a failed one included). The caller deletes
    /// its partial file.
    pub fn cancel(&mut self, id: &str) -> Result<()> {
        let i = self.get_or_err(id)?;
        if !matches!(i.state, DownloadState::Done | DownloadState::Cancelled) {
            i.state = DownloadState::Cancelled;
            i.speed_bps = 0.0;
            i.eta_s = None;
        }
        Ok(())
    }

    /// Drop a finished entry from the list (the downloaded file is not touched).
    pub fn remove(&mut self, id: &str) -> Result<()> {
        let i = self.get_or_err(id)?;
        if !i.state.is_finished() {
            return Err(Error::Invalid("cancel the download before removing it from the list".into()));
        }
        self.items.retain(|i| i.id != id);
        Ok(())
    }

    pub fn clear_finished(&mut self) {
        self.items.retain(|i| !i.state.is_finished());
    }

    /// Bytes still to download for unfinished items whose destination passes `filter`.
    pub fn pending_bytes(&self, filter: impl Fn(&DownloadItem) -> bool) -> u64 {
        self.items
            .iter()
            .filter(|i| !i.state.is_finished() && filter(i))
            .map(|i| i.total.saturating_sub(i.downloaded))
            .sum()
    }
}

fn same_path(a: &str, b: &str) -> bool {
    let n = |s: &str| s.replace('\\', "/").to_lowercase();
    n(a) == n(b)
}

/// Where a Hugging Face file goes in the library: `<models>/<publisher>/<repo>/<file name>`.
/// Rejects repo ids and paths that could leave the library folder.
pub fn dest_for(models_dir: &Path, repo: &str, path: &str) -> Result<PathBuf> {
    let parts: Vec<&str> = repo.split('/').collect();
    let ok = |p: &str| !p.is_empty() && p != "." && p != ".." && !p.contains(['\\', ':']);
    if parts.len() != 2 || !parts.iter().all(|p| ok(p)) {
        return Err(Error::Invalid(format!("'{repo}' is not a Hugging Face repo id")));
    }
    let file = path.rsplit('/').next().unwrap_or("");
    if !ok(file) || path.contains('\\') || path.split('/').any(|c| c == "..") {
        return Err(Error::Invalid(format!("'{path}' is not a file in the repo")));
    }
    Ok(models_dir.join(parts[0]).join(parts[1]).join(file))
}

/// The partial file next to a download's destination (`model.gguf.part`).
pub fn part_path(dest: &Path) -> PathBuf {
    let mut s = dest.as_os_str().to_owned();
    s.push(".part");
    PathBuf::from(s)
}

/// The chunk map of a parallel download (`model.gguf.part.chunks.json`).
pub fn chunks_path(dest: &Path) -> PathBuf {
    let mut s = part_path(dest).into_os_string();
    s.push(".chunks.json");
    PathBuf::from(s)
}

/// Bytes on disk for a partial download (resumes start from here).
pub fn partial_bytes(dest: &Path) -> u64 {
    if let Ok(t) = std::fs::read_to_string(chunks_path(dest)) {
        if let Ok(m) = serde_json::from_str::<ChunkMap>(&t) {
            return m.done();
        }
    }
    std::fs::metadata(part_path(dest)).map(|m| m.len()).unwrap_or(0)
}

/// Delete a download's partial file and chunk map (Anvil's own temporary files only).
pub fn remove_partial(dest: &Path) {
    let _ = std::fs::remove_file(part_path(dest));
    let _ = std::fs::remove_file(chunks_path(dest));
}

// ─── Disk space ───

/// Space kept free on the drive after every queued download finishes.
pub const DISK_RESERVE: u64 = 2 << 30;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SpaceCheck {
    pub ok: bool,
    /// Bytes the queued downloads on this drive still need, this one included.
    pub needed: u64,
    pub available: u64,
    pub reserve: u64,
    pub mount: Option<String>,
}

/// The disk holding `path`: the longest mount point that is a prefix of it (case-insensitive,
/// either slash).
pub fn disk_for<'a>(disks: &'a [Disk], path: &Path) -> Option<&'a Disk> {
    let p = path.display().to_string().replace('\\', "/").to_lowercase();
    let p = p.trim_start_matches("//?/").to_string();
    disks
        .iter()
        .filter(|d| {
            let m = d.mount.replace('\\', "/").to_lowercase();
            let m = m.trim_end_matches('/');
            !d.mount.is_empty() && (p == m || p.starts_with(&format!("{m}/")))
        })
        .max_by_key(|d| d.mount.len())
}

/// Is there room for `needed` more bytes while keeping `reserve` free? Unknown disks pass
/// (the transfer then fails with the OS error if the drive fills).
pub fn check_space(needed: u64, disk: Option<&Disk>, reserve: u64) -> SpaceCheck {
    match disk {
        Some(d) => SpaceCheck {
            ok: needed.saturating_add(reserve) <= d.available_bytes,
            needed,
            available: d.available_bytes,
            reserve,
            mount: Some(d.mount.clone()),
        },
        None => SpaceCheck { ok: true, needed, available: 0, reserve, mount: None },
    }
}

impl SpaceCheck {
    pub fn message(&self) -> String {
        format!(
            "Not enough disk space on {}: the queued downloads need {:.1} GB, {:.1} GB is free, and Anvil keeps {:.1} GB spare.",
            self.mount.as_deref().unwrap_or("the drive"),
            self.needed as f64 / 1e9,
            self.available as f64 / 1e9,
            self.reserve as f64 / 1e9
        )
    }
}

// ─── Speed and ETA ───

/// Download speed over a sliding window.
#[derive(Debug, Default, Clone)]
pub struct SpeedMeter {
    samples: VecDeque<(f64, u64)>,
}

impl SpeedMeter {
    pub const WINDOW_S: f64 = 5.0;

    /// Record that `bytes` have been downloaded in total at time `t` (seconds).
    pub fn sample(&mut self, t: f64, bytes: u64) {
        self.samples.push_back((t, bytes));
        while self.samples.len() > 2 && self.samples.front().is_some_and(|(t0, _)| t - t0 > Self::WINDOW_S) {
            self.samples.pop_front();
        }
    }

    pub fn bytes_per_s(&self) -> f64 {
        match (self.samples.front(), self.samples.back()) {
            (Some((t0, b0)), Some((t1, b1))) if t1 > t0 => b1.saturating_sub(*b0) as f64 / (t1 - t0),
            _ => 0.0,
        }
    }

    /// Seconds to download `remaining` bytes at the current speed.
    pub fn eta(&self, remaining: u64) -> Option<f64> {
        let s = self.bytes_per_s();
        (s > 0.0).then(|| remaining as f64 / s)
    }
}

// ─── Network settings, speed limit and retries ───

/// How downloads use the network (Settings, Downloads). The defaults are fast. A home router
/// that hangs after a while at full speed wants a speed limit, fewer connections and one file
/// at a time (`DownloadSettings::stable`).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct DownloadSettings {
    /// Most megabytes (10^6 bytes) per second for all downloads together. 0 is no limit.
    pub speed_limit_mbps: f64,
    /// Connections per large file, 1 to `MAX_CONNECTIONS`.
    pub connections: u32,
    /// Files downloaded at the same time, 1 to `MAX_FILES_AT_ONCE`.
    pub max_active: usize,
    /// When a connection drops or stalls, wait and resume on its own (`retry_delay`) instead of
    /// marking the download failed.
    pub auto_retry: bool,
    /// Hold downloads while a benchmark runs (they share the disk, CPU and network with the
    /// engine and make its numbers slower), and start them again when it ends.
    pub pause_during_bench: bool,
}

/// What a download waiting for a benchmark shows.
pub const BENCH_HOLD_NOTICE: &str = "Waiting for the benchmark to finish, so it does not slow the run.";

pub const MAX_CONNECTIONS: u32 = 8;
pub const MAX_FILES_AT_ONCE: usize = 4;

impl Default for DownloadSettings {
    fn default() -> Self {
        DownloadSettings { speed_limit_mbps: 0.0, connections: PARALLEL_CONNECTIONS, max_active: 2, auto_retry: true, pause_during_bench: true }
    }
}

impl DownloadSettings {
    /// The gentle preset: one file over one connection, retries on. The speed limit is kept
    /// (only the user knows their line); without one it starts at `STABLE_LIMIT_MBPS`.
    pub fn stable(&self) -> DownloadSettings {
        let limit = if self.limit_bytes_per_s() > 0 { self.speed_limit_mbps } else { STABLE_LIMIT_MBPS };
        DownloadSettings { speed_limit_mbps: limit, connections: 1, max_active: 1, auto_retry: true, pause_during_bench: self.pause_during_bench }
    }

    pub fn connections(&self) -> u32 {
        self.connections.clamp(1, MAX_CONNECTIONS)
    }

    pub fn max_active(&self) -> usize {
        self.max_active.clamp(1, MAX_FILES_AT_ONCE)
    }

    /// The limit in bytes per second, 0 for none (also for negative or odd values).
    pub fn limit_bytes_per_s(&self) -> u64 {
        let m = self.speed_limit_mbps;
        if m.is_finite() && m > 0.0 { (m * 1_000_000.0) as u64 } else { 0 }
    }
}

/// The stable preset's starting limit (about 80 Mbit/s), when the user has not set one.
pub const STABLE_LIMIT_MBPS: f64 = 10.0;

/// Seconds of unused speed a transfer may catch up on at once.
const BURST_S: f64 = 0.25;

/// One step of the speed limit, as plain arithmetic on a virtual clock: `next_free` is when
/// the bytes sent so far are paid for. Taking `bytes` at `now` returns the new `next_free` and
/// how long to wait before using them. An idle limiter gives at most `BURST_S` of credit.
pub fn limit_step(next_free: f64, now: f64, bytes: u64, rate: u64) -> (f64, f64) {
    if rate == 0 {
        return (now, 0.0);
    }
    let start = next_free.max(now - BURST_S);
    let end = start + bytes as f64 / rate as f64;
    (end, (end - now).max(0.0))
}

/// The speed limit shared by every running download. The rate can change while they run
/// (Settings saved); 0 turns it off.
#[derive(Debug)]
pub struct Throttle {
    rate: AtomicU64,
    origin: std::time::Instant,
    next_free: Mutex<f64>,
}

impl Throttle {
    pub fn new(bytes_per_s: u64) -> Throttle {
        Throttle { rate: AtomicU64::new(bytes_per_s), origin: std::time::Instant::now(), next_free: Mutex::new(0.0) }
    }

    pub fn set_rate(&self, bytes_per_s: u64) {
        self.rate.store(bytes_per_s, Ordering::Relaxed);
    }

    pub fn rate(&self) -> u64 {
        self.rate.load(Ordering::Relaxed)
    }

    /// Wait until `bytes` more fit under the limit. Reading slower makes the server send
    /// slower (TCP flow control), so the line is never filled.
    pub async fn take(&self, bytes: u64) {
        let rate = self.rate();
        if rate == 0 {
            return;
        }
        let wait = {
            let mut next = self.next_free.lock().unwrap();
            let (n, wait) = limit_step(*next, self.origin.elapsed().as_secs_f64(), bytes, rate);
            *next = n;
            wait
        };
        if wait > 0.0 {
            tokio::time::sleep(std::time::Duration::from_secs_f64(wait.min(60.0))).await;
        }
    }
}

/// Pauses before automatic retries, in seconds. Six tries cover a router restart.
pub const RETRY_DELAYS_S: [u64; 6] = [5, 15, 30, 60, 120, 300];

/// How long to wait before retry number `attempt` (0 is the first retry), or `None` when the
/// retries are used up.
pub fn retry_delay(attempt: usize) -> Option<std::time::Duration> {
    RETRY_DELAYS_S.get(attempt).map(|s| std::time::Duration::from_secs(*s))
}

/// A connection that stops sending for this long is dropped (and retried), instead of hanging
/// the download forever when the router stops forwarding.
pub const STALL_TIMEOUT_S: u64 = 60;
pub const CONNECT_TIMEOUT_S: u64 = 30;

/// The HTTP client for model downloads: stalls and slow connects end in an error that the
/// queue retries.
pub fn download_client() -> Result<reqwest::Client> {
    client_with(Default::default())
}

/// `download_client` that sends `headers` with every request.
pub(crate) fn client_with(headers: reqwest::header::HeaderMap) -> Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .user_agent("anvil-app")
        .default_headers(headers)
        .connect_timeout(std::time::Duration::from_secs(CONNECT_TIMEOUT_S))
        .read_timeout(std::time::Duration::from_secs(STALL_TIMEOUT_S))
        .build()?)
}

/// Is this download error a network hiccup worth retrying (dropped or stalled connection, a
/// server error, rate limiting), rather than something a retry cannot fix (a gated repo, a
/// missing file, a bad checksum, a full disk, a pause)?
pub fn is_retryable(e: &Error) -> bool {
    match e {
        Error::Http(m) => {
            if m == "no-range" || m.starts_with(SIZE_CHANGED) || m.contains("refused the resume") || m.starts_with(crate::hf::REFUSED) {
                return false;
            }
            match http_status_in(m) {
                Some(s) => s == 408 || s == 429 || s >= 500,
                None => true,
            }
        }
        _ => false,
    }
}

/// The status code in an `hf::http_error` message ("<url> returned 503 Service Unavailable").
fn http_status_in(m: &str) -> Option<u16> {
    let rest = &m[m.rfind(" returned ")? + " returned ".len()..];
    rest.split_whitespace().next()?.parse().ok()
}

// ─── Parallel chunks ───

/// Files at least this big are fetched over several ranged connections.
pub const PARALLEL_THRESHOLD: u64 = 1 << 30;
/// Connections per file.
pub const PARALLEL_CONNECTIONS: u32 = 4;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Chunk {
    pub start: u64,
    /// Exclusive.
    pub end: u64,
    /// Bytes of this chunk already on disk, from `start`.
    pub done: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ChunkMap {
    pub total: u64,
    pub chunks: Vec<Chunk>,
}

impl ChunkMap {
    /// Split `total` bytes into `parts` nearly equal ranges (no empty ones).
    pub fn plan(total: u64, parts: u32) -> ChunkMap {
        let parts = (parts.max(1) as u64).min(total.max(1));
        let size = total.div_ceil(parts);
        let chunks = (0..parts)
            .map(|i| Chunk { start: i * size, end: ((i + 1) * size).min(total), done: 0 })
            .filter(|c| c.end > c.start)
            .collect();
        ChunkMap { total, chunks }
    }

    pub fn done(&self) -> u64 {
        self.chunks.iter().map(|c| c.done.min(c.end - c.start)).sum()
    }

    pub fn complete(&self) -> bool {
        self.chunks.iter().all(|c| c.start + c.done >= c.end)
    }

    /// The HTTP range still missing for chunk `i` (`bytes=a-b`, inclusive end), if any.
    pub fn range_header(&self, i: usize) -> Option<String> {
        let c = self.chunks.get(i)?;
        let from = c.start + c.done;
        (from < c.end).then(|| format!("bytes={}-{}", from, c.end - 1))
    }
}

const SIZE_CHANGED: &str = "size-changed:";

/// The real length from a `download_chunked` error that found the file has another size.
pub fn size_changed(e: &Error) -> Option<u64> {
    match e {
        Error::Http(m) => m.strip_prefix(SIZE_CHANGED)?.parse().ok(),
        _ => None,
    }
}

/// A partial file with no chunk map that is as big as the whole file: either a finished single
/// stream or a parallel download's preallocated file (zeros) whose map was never written.
/// Without a checksum to tell them apart, it must start over.
pub fn suspicious_partial(dest: &Path, total: u64, has_sha256: bool) -> bool {
    if has_sha256 || total == 0 || chunks_path(dest).exists() {
        return false;
    }
    std::fs::metadata(part_path(dest)).is_ok_and(|m| m.len() >= total)
}

/// Should this file use parallel connections?
pub fn use_parallel(total: u64) -> bool {
    total >= PARALLEL_THRESHOLD
}

/// Download `url` (a Hugging Face resolve URL) of `total` bytes to `dest` over
/// `connections` ranged requests, writing each range in place in `dest.part` and recording
/// progress in the chunk map so a pause or a restart resumes every range where it stopped.
/// At most `connections` ranges run at once (a map planned with more, from before the setting
/// changed, still finishes every range). `throttle` is the shared speed limit, if any.
/// `token` signs in to Hugging Face, for gated repos.
/// Verifies SHA-256 at the end when given. `cancel` stops all ranges (the partial file stays).
/// Returns `Err(Error::Http("no-range"))` when the server ignores ranges, so the caller can
/// fall back to one stream, and `Err(Error::Http("size-changed:N"))` (see `size_changed`) when
/// the file's real length in `Content-Range` is not `total`, so the caller can plan again with N
/// instead of writing a truncated or padded file.
#[allow(clippy::too_many_arguments)]
pub async fn download_chunked(
    url: &str,
    dest: &Path,
    total: u64,
    sha256: Option<&str>,
    connections: u32,
    token: Option<&str>,
    throttle: Option<Arc<Throttle>>,
    cancel: Arc<AtomicBool>,
    progress: Arc<dyn Fn(u64) + Send + Sync>,
) -> Result<()> {
    use futures_util::StreamExt;
    use tokio::io::{AsyncSeekExt, AsyncWriteExt};

    if let Some(parent) = dest.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }
    let part = part_path(dest);
    let map_path = chunks_path(dest);
    let map = match std::fs::read_to_string(&map_path).ok().and_then(|t| serde_json::from_str::<ChunkMap>(&t).ok()) {
        Some(m) if m.total == total && part.exists() => m,
        _ => {
            let f = std::fs::OpenOptions::new().create(true).truncate(true).write(true).open(&part)?;
            f.set_len(total)?;
            let m = ChunkMap::plan(total, connections);
            crate::store::write_atomic(&map_path, serde_json::to_string(&m)?.as_bytes())?;
            m
        }
    };
    let client = client_with(crate::hf::auth_headers(token)?)?;
    let signed_in = token.is_some();
    let done_counter = Arc::new(AtomicU64::new(map.done()));
    let shared = Arc::new(Mutex::new(map));
    progress(done_counter.load(Ordering::Relaxed));

    let n = shared.lock().unwrap().chunks.len();
    // Set when one range finds the file has another size: the others stop too.
    let stop_ranges = Arc::new(AtomicBool::new(false));
    let tasks = (0..n).map(|i| {
        let client = client.clone();
        let shared = shared.clone();
        let done_counter = done_counter.clone();
        let cancel = cancel.clone();
        let progress = progress.clone();
        let part = part.clone();
        let map_path = map_path.clone();
        let url = url.to_string();
        let cancel_others = stop_ranges.clone();
        let throttle = throttle.clone();
        async move {
            let Some(range) = shared.lock().unwrap().range_header(i) else { return Ok(()) };
            let resp = client.get(&url).header(reqwest::header::RANGE, range).send().await?;
            if resp.status().as_u16() == 200 {
                return Err(Error::Http("no-range".into()));
            }
            if resp.status().as_u16() != 206 {
                return Err(crate::hf::http_error(&url, resp.status(), signed_in));
            }
            let full = resp.headers().get(reqwest::header::CONTENT_RANGE).and_then(|v| v.to_str().ok()).and_then(crate::hf::content_range_total);
            if let Some(n) = full.filter(|n| *n != total) {
                cancel_others.store(true, Ordering::Relaxed);
                return Err(Error::Http(format!("{SIZE_CHANGED}{n}")));
            }
            let offset = {
                let m = shared.lock().unwrap();
                m.chunks[i].start + m.chunks[i].done
            };
            let mut file = tokio::fs::OpenOptions::new().write(true).open(&part).await?;
            file.seek(std::io::SeekFrom::Start(offset)).await?;
            let mut stream = resp.bytes_stream();
            let mut since_save = 0u64;
            while let Some(bytes) = stream.next().await {
                if cancel.load(Ordering::Relaxed) || cancel_others.load(Ordering::Relaxed) {
                    break;
                }
                let bytes = bytes?;
                if let Some(t) = &throttle {
                    t.take(bytes.len() as u64).await;
                }
                let room = {
                    let m = shared.lock().unwrap();
                    let c = &m.chunks[i];
                    (c.end - c.start - c.done) as usize
                };
                let slice = &bytes[..bytes.len().min(room)];
                file.write_all(slice).await?;
                shared.lock().unwrap().chunks[i].done += slice.len() as u64;
                since_save += slice.len() as u64;
                let total_done = done_counter.fetch_add(slice.len() as u64, Ordering::Relaxed) + slice.len() as u64;
                progress(total_done);
                if since_save >= 64 << 20 {
                    since_save = 0;
                    file.flush().await?;
                    // On disk before the map says so: a power cut must not leave the map
                    // counting bytes that are still zeros.
                    file.sync_data().await?;
                    let snapshot = serde_json::to_string(&*shared.lock().unwrap())?;
                    crate::store::write_atomic(&map_path, snapshot.as_bytes())?;
                }
                if slice.len() < bytes.len() {
                    break;
                }
            }
            file.flush().await?;
            file.sync_data().await?;
            Ok::<(), Error>(())
        }
    });
    let results: Vec<Result<()>> = futures_util::stream::iter(tasks).buffer_unordered(connections.max(1) as usize).collect().await;
    let snapshot = serde_json::to_string(&*shared.lock().unwrap())?;
    crate::store::write_atomic(&map_path, snapshot.as_bytes())?;
    if cancel.load(Ordering::Relaxed) {
        return Err(Error::Other("download paused".into()));
    }
    let mut errors: Vec<Error> = results.into_iter().filter_map(|r| r.err()).collect();
    // A size change explains the other ranges' errors: report it first.
    if let Some(pos) = errors.iter().position(|e| size_changed(e).is_some()) {
        return Err(errors.swap_remove(pos));
    }
    if let Some(e) = errors.into_iter().next() {
        return Err(e);
    }
    if !shared.lock().unwrap().complete() {
        return Err(Error::Http("the server closed a connection early; resume to continue".into()));
    }
    if let Some(expected) = sha256 {
        let p = part.clone();
        let got = tokio::task::spawn_blocking(move || crate::library::shared::sha256_file(&p))
            .await
            .map_err(|e| Error::Other(e.to_string()))??;
        if !got.eq_ignore_ascii_case(expected) {
            remove_partial(dest);
            return Err(Error::Invalid(format!("checksum mismatch: expected {expected}, got {got}")));
        }
    }
    tokio::fs::rename(&part, dest).await?;
    let _ = tokio::fs::remove_file(&map_path).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(id: &str, dest: &str, total: u64) -> DownloadItem {
        DownloadItem {
            id: id.into(),
            repo: "u/r".into(),
            path: format!("{id}.gguf"),
            dest: dest.into(),
            sha256: None,
            total,
            downloaded: 0,
            state: DownloadState::Queued,
            error: None,
            added_at: "2026-11-30T00:00:00Z".into(),
            finished_at: None,
            speed_bps: 0.0,
            eta_s: None,
            connections: 0,
            notice: None,
            revision: None,
        }
    }

    #[test]
    fn size_changes_and_suspicious_partials() {
        assert_eq!(size_changed(&Error::Http("size-changed:1234".into())), Some(1234));
        assert_eq!(size_changed(&Error::Http("no-range".into())), None);
        let d = tempfile::tempdir().unwrap();
        let dest = d.path().join("m.gguf");
        assert!(!suspicious_partial(&dest, 10, false), "no part file");
        std::fs::write(part_path(&dest), vec![0u8; 10]).unwrap();
        assert!(suspicious_partial(&dest, 10, false));
        assert!(!suspicious_partial(&dest, 10, true), "the checksum will tell");
        assert!(!suspicious_partial(&dest, 11, false), "a single stream stopped part way");
        std::fs::write(chunks_path(&dest), "{}").unwrap();
        assert!(!suspicious_partial(&dest, 10, false), "a chunk map knows what is written");
    }

    #[test]
    fn a_benchmark_holds_downloads_in_the_queue_and_lets_them_go() {
        let mut q = DownloadQueue::default();
        for (i, d) in ["run", "wait", "paused", "done"].iter().enumerate() {
            q.enqueue(item(d, &format!("/m/{i}.gguf"), 10)).unwrap();
        }
        q.get_mut("run").unwrap().state = DownloadState::Running;
        q.get_mut("run").unwrap().speed_bps = 5.0;
        q.get_mut("paused").unwrap().state = DownloadState::Paused;
        q.get_mut("done").unwrap().state = DownloadState::Done;
        q.mark_held();
        q.requeue_held("run");
        q.requeue_held("done");
        let held: Vec<_> = q.items.iter().filter(|i| i.notice.as_deref() == Some(BENCH_HOLD_NOTICE)).map(|i| i.id.as_str()).collect();
        assert_eq!(held, ["run", "wait"], "running and queued wait; the user's own pause and finished ones stay as they are");
        let run = q.get("run").unwrap();
        assert_eq!((run.state, run.speed_bps), (DownloadState::Queued, 0.0), "back in the queue, so it starts again on its own");
        assert_eq!(q.get("done").unwrap().state, DownloadState::Done);
        assert_eq!(q.get("paused").unwrap().state, DownloadState::Paused);
        q.get_mut("paused").unwrap().notice = Some("Connection lost".into());
        q.clear_held();
        assert!(q.items.iter().all(|i| i.notice.as_deref() != Some(BENCH_HOLD_NOTICE)));
        assert_eq!(q.get("paused").unwrap().notice.as_deref(), Some("Connection lost"), "other notes are kept");
    }

    #[test]
    fn queue_starts_up_to_max_active_in_order() {
        let mut q = DownloadQueue::default();
        for (i, d) in ["a", "b", "c"].iter().enumerate() {
            q.enqueue(item(d, &format!("/m/{i}.gguf"), 10)).unwrap();
        }
        assert_eq!(q.next_to_start(), vec!["a", "b"]);
        q.get_mut("a").unwrap().state = DownloadState::Running;
        assert_eq!(q.next_to_start(), vec!["b"]);
        q.max_active = 1;
        assert!(q.next_to_start().is_empty());
    }

    #[test]
    fn refuses_the_same_file_twice_until_finished() {
        let mut q = DownloadQueue::default();
        q.enqueue(item("a", "C:\\m\\x.gguf", 10)).unwrap();
        assert!(q.enqueue(item("b", "c:/m/X.gguf", 10)).is_err());
        q.get_mut("a").unwrap().state = DownloadState::Done;
        q.enqueue(item("b", "c:/m/X.gguf", 10)).unwrap();
        assert_eq!(q.items.len(), 1, "the finished entry is replaced");
    }

    #[test]
    fn pause_resume_cancel_remove() {
        let mut q = DownloadQueue::default();
        q.enqueue(item("a", "/m/a", 10)).unwrap();
        q.get_mut("a").unwrap().state = DownloadState::Running;
        q.pause("a").unwrap();
        assert_eq!(q.get("a").unwrap().state, DownloadState::Paused);
        assert!(q.next_to_start().is_empty());
        q.resume("a").unwrap();
        assert_eq!(q.next_to_start(), vec!["a"]);
        assert!(q.remove("a").is_err(), "unfinished");
        q.cancel("a").unwrap();
        assert_eq!(q.get("a").unwrap().state, DownloadState::Cancelled);
        q.resume("a").unwrap();
        assert_eq!(q.get("a").unwrap().state, DownloadState::Cancelled, "a cancelled download stays cancelled");
        q.remove("a").unwrap();
        assert!(q.items.is_empty());
        q.enqueue(item("f", "/m/f", 10)).unwrap();
        q.get_mut("f").unwrap().state = DownloadState::Failed;
        q.cancel("f").unwrap();
        assert_eq!(q.get("f").unwrap().state, DownloadState::Cancelled, "a failed download can be cancelled");
        assert!(q.pause("nope").is_err());
    }

    #[test]
    fn persists_and_requeues_running_downloads_after_a_restart() {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("downloads.json");
        assert_eq!(DownloadQueue::load(&path).unwrap(), DownloadQueue::default());
        let mut q = DownloadQueue::default();
        q.enqueue(item("a", "/m/a", 10)).unwrap();
        q.enqueue(item("b", "/m/b", 10)).unwrap();
        q.get_mut("a").unwrap().state = DownloadState::Running;
        q.get_mut("a").unwrap().speed_bps = 5.0;
        q.get_mut("b").unwrap().state = DownloadState::Paused;
        q.save(&path).unwrap();
        let back = DownloadQueue::load(&path).unwrap();
        assert_eq!(back.get("a").unwrap().state, DownloadState::Queued);
        assert_eq!(back.get("a").unwrap().speed_bps, 0.0);
        assert_eq!(back.get("b").unwrap().state, DownloadState::Paused, "a paused download stays paused");
        q.clear_finished();
    }

    #[test]
    fn destinations_stay_inside_the_library() {
        let m = Path::new("/lib");
        assert_eq!(dest_for(m, "unsloth/Qwen-GGUF", "Q4/model-Q4.gguf").unwrap(), m.join("unsloth").join("Qwen-GGUF").join("model-Q4.gguf"));
        for (repo, path) in [("../x", "a.gguf"), ("a", "a.gguf"), ("a/b/c", "a.gguf"), ("a/b", "../a.gguf"), ("a/b", "x\\..\\a.gguf"), ("a/..", "a.gguf"), ("a/b", "")] {
            assert!(dest_for(m, repo, path).is_err(), "{repo} {path}");
        }
        assert_eq!(part_path(Path::new("/lib/a.gguf")), PathBuf::from("/lib/a.gguf.part"));
        assert_eq!(chunks_path(Path::new("/lib/a.gguf")), PathBuf::from("/lib/a.gguf.part.chunks.json"));
    }

    fn disk(mount: &str, free: u64) -> Disk {
        Disk { name: "d".into(), mount: mount.into(), kind: "SSD".into(), total_bytes: free * 2, available_bytes: free }
    }

    #[test]
    fn picks_the_disk_of_a_path_and_checks_space() {
        let disks = vec![disk("C:\\", 100), disk("D:\\", 5), disk("/", 1), disk("/mnt/data", 7)];
        assert_eq!(disk_for(&disks, Path::new("C:\\Users\\me\\Anvil\\models\\a.gguf")).unwrap().mount, "C:\\");
        assert_eq!(disk_for(&disks, Path::new("d:/x")).unwrap().mount, "D:\\");
        assert_eq!(disk_for(&disks, Path::new("/mnt/data/x")).unwrap().mount, "/mnt/data");
        assert_eq!(disk_for(&disks, Path::new("/mnt/database/x")).unwrap().mount, "/", "a prefix must end at a folder");
        assert!(disk_for(&disks, Path::new("E:\\x")).is_none());

        let ok = check_space(50, Some(&disks[0]), 10);
        assert!(ok.ok);
        let full = check_space(95, Some(&disks[0]), 10);
        assert!(!full.ok);
        assert!(full.message().contains("Not enough disk space on C:\\"));
        assert!(check_space(u64::MAX, None, 10).ok);
    }

    #[test]
    fn pending_bytes_count_only_unfinished_items() {
        let mut q = DownloadQueue::default();
        q.enqueue(item("a", "/m/a", 100)).unwrap();
        q.get_mut("a").unwrap().downloaded = 40;
        q.enqueue(item("b", "/m/b", 50)).unwrap();
        q.get_mut("b").unwrap().state = DownloadState::Done;
        q.enqueue(item("c", "/other/c", 7)).unwrap();
        assert_eq!(q.pending_bytes(|_| true), 67);
        assert_eq!(q.pending_bytes(|i| i.dest.starts_with("/m")), 60);
    }

    #[test]
    fn speed_and_eta() {
        let mut s = SpeedMeter::default();
        assert_eq!(s.eta(10), None);
        s.sample(0.0, 0);
        s.sample(1.0, 100);
        s.sample(2.0, 200);
        assert_eq!(s.bytes_per_s(), 100.0);
        assert_eq!(s.eta(1000), Some(10.0));
        s.sample(10.0, 1000);
        // Old samples fall out of the 5 s window (two are always kept).
        assert!((s.bytes_per_s() - 100.0).abs() < 1e-9);
        s.sample(11.0, 1000);
        assert_eq!(s.bytes_per_s(), 0.0);
    }

    #[test]
    fn chunk_plans_cover_the_file_and_resume() {
        let m = ChunkMap::plan(10, 4);
        assert_eq!(m.chunks.iter().map(|c| (c.start, c.end)).collect::<Vec<_>>(), vec![(0, 3), (3, 6), (6, 9), (9, 10)]);
        assert_eq!(ChunkMap::plan(2, 4).chunks.len(), 2);
        assert_eq!(ChunkMap::plan(0, 4).chunks.len(), 0);
        let mut m = ChunkMap::plan(100, 2);
        assert_eq!(m.range_header(0).as_deref(), Some("bytes=0-49"));
        m.chunks[0].done = 20;
        m.chunks[1].done = 50;
        assert_eq!(m.range_header(0).as_deref(), Some("bytes=20-49"));
        assert_eq!(m.range_header(1), None);
        assert_eq!(m.done(), 70);
        assert!(!m.complete());
        m.chunks[0].done = 50;
        assert!(m.complete());
        assert!(use_parallel(2 << 30) && !use_parallel(10 << 20));
    }

    #[test]
    fn partial_bytes_read_the_chunk_map_or_the_part_file() {
        let d = tempfile::tempdir().unwrap();
        let dest = d.path().join("m.gguf");
        assert_eq!(partial_bytes(&dest), 0);
        std::fs::write(part_path(&dest), b"12345").unwrap();
        assert_eq!(partial_bytes(&dest), 5);
        let mut m = ChunkMap::plan(1000, 2);
        m.chunks[1].done = 30;
        std::fs::write(chunks_path(&dest), serde_json::to_string(&m).unwrap()).unwrap();
        assert_eq!(partial_bytes(&dest), 30);
        remove_partial(&dest);
        assert!(!part_path(&dest).exists() && !chunks_path(&dest).exists());
    }

    #[test]
    fn download_settings_clamp_and_the_stable_preset() {
        let d = DownloadSettings::default();
        assert_eq!((d.connections(), d.max_active(), d.limit_bytes_per_s(), d.auto_retry), (4, 2, 0, true));
        let odd = DownloadSettings { speed_limit_mbps: -3.0, connections: 0, max_active: 99, auto_retry: false, pause_during_bench: true };
        assert_eq!((odd.connections(), odd.max_active(), odd.limit_bytes_per_s()), (1, MAX_FILES_AT_ONCE, 0));
        assert_eq!(DownloadSettings { speed_limit_mbps: f64::NAN, ..d.clone() }.limit_bytes_per_s(), 0);
        let s = d.stable();
        assert_eq!((s.connections, s.max_active, s.speed_limit_mbps, s.auto_retry), (1, 1, STABLE_LIMIT_MBPS, true));
        let mine = DownloadSettings { speed_limit_mbps: 4.5, ..d.clone() }.stable();
        assert_eq!(mine.limit_bytes_per_s(), 4_500_000, "the stable preset keeps the user's own limit");
        // Settings files from before this field read as the defaults.
        let old: crate::store::Settings = serde_json::from_str("{}").unwrap();
        assert_eq!(old.downloads, DownloadSettings::default());
        let partial: DownloadSettings = serde_json::from_str(r#"{"speed_limit_mbps": 2}"#).unwrap();
        assert_eq!((partial.limit_bytes_per_s(), partial.connections()), (2_000_000, 4));
        assert!(partial.pause_during_bench, "holding downloads during benchmarks is on unless turned off");
        assert!(!DownloadSettings { pause_during_bench: false, ..d.clone() }.stable().pause_during_bench, "the stable preset keeps the user's choice");
    }

    #[test]
    fn the_speed_limit_paces_bytes_and_allows_a_small_burst() {
        // 1000 bytes/s: an idle limiter lets a quarter second through at once.
        let (next, wait) = limit_step(0.0, 10.0, 250, 1000);
        assert_eq!((next, wait), (10.0, 0.0));
        // Then every byte waits its turn.
        let (next, wait) = limit_step(next, 10.0, 500, 1000);
        assert!((next - 10.5).abs() < 1e-9 && (wait - 0.5).abs() < 1e-9);
        // Sending 10 000 bytes in 100-byte pieces from idle, with no time passing, ends 10 s (less the burst) later.
        let mut n = -100.0;
        let mut last = 0.0;
        for _ in 0..100 {
            let (x, w) = limit_step(n, 0.0, 100, 1000);
            n = x;
            last = w;
        }
        assert!((last - 9.75).abs() < 1e-9, "{last}");
        // No limit: never waits.
        assert_eq!(limit_step(123.0, 1.0, 1 << 30, 0), (1.0, 0.0));
    }

    #[test]
    fn retries_only_network_hiccups_with_growing_pauses() {
        assert_eq!(retry_delay(0), Some(std::time::Duration::from_secs(5)));
        assert!(retry_delay(1) < retry_delay(2));
        assert_eq!(retry_delay(RETRY_DELAYS_S.len()), None);
        let http = |m: &str| Error::Http(m.into());
        assert!(is_retryable(&http("error decoding response body: operation timed out")));
        assert!(is_retryable(&http("the server closed a connection early; resume to continue")));
        assert!(is_retryable(&http("https://huggingface.co/x returned 503 Service Unavailable")));
        assert!(is_retryable(&http("https://huggingface.co/x returned 429 Too Many Requests")));
        assert!(!is_retryable(&http("https://huggingface.co/x returned 404 Not Found")));
        assert!(!is_retryable(&http("Hugging Face refused x (403 Forbidden): the repo is probably gated.")));
        assert!(!is_retryable(&http("no-range")));
        assert!(!is_retryable(&http("size-changed:12")));
        assert!(!is_retryable(&Error::Invalid("checksum mismatch".into())));
        assert!(!is_retryable(&Error::Other("download paused".into())));
        assert!(!is_retryable(&Error::Io(std::io::Error::other("disk full"))));
    }

    /// A tiny local HTTP server that serves `body` and honours `Range` (or ignores it), so the
    /// parallel downloader is tested without the network.
    async fn serve(body: Vec<u8>, ranges: bool) -> String {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let body = Arc::new(body);
        tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else { return };
                let body = body.clone();
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 4096];
                    let n = sock.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]).to_lowercase();
                    let range = req.lines().find_map(|l| l.strip_prefix("range: bytes=")).map(|r| {
                        let (a, b) = r.trim().split_once('-').unwrap();
                        (a.parse::<usize>().unwrap(), b.parse::<usize>().unwrap())
                    });
                    let (status, slice, extra) = match range {
                        Some((a, b)) if ranges => ("206 Partial Content", &body[a..=b], format!("Content-Range: bytes {a}-{b}/{}\r\n", body.len())),
                        _ => ("200 OK", &body[..], String::new()),
                    };
                    let head = format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\n{extra}Connection: close\r\n\r\n", slice.len());
                    let _ = sock.write_all(head.as_bytes()).await;
                    let _ = sock.write_all(slice).await;
                });
            }
        });
        format!("http://{addr}/file.gguf")
    }

    fn sha(bytes: &[u8]) -> String {
        use sha2::{Digest, Sha256};
        crate::library::shared::hex(&Sha256::digest(bytes))
    }

    #[tokio::test]
    async fn parallel_download_writes_every_range_and_checks_the_hash() {
        let body: Vec<u8> = (0..1_000_003u32).map(|i| (i * 7 % 251) as u8).collect();
        let url = serve(body.clone(), true).await;
        let d = tempfile::tempdir().unwrap();
        let dest = d.path().join("u").join("r").join("m.gguf");
        let seen = Arc::new(AtomicU64::new(0));
        let s2 = seen.clone();
        let progress: Arc<dyn Fn(u64) + Send + Sync> = Arc::new(move |n| s2.store(n, Ordering::Relaxed));
        download_chunked(&url, &dest, body.len() as u64, Some(&sha(&body)), 4, None, None, Arc::new(AtomicBool::new(false)), progress).await.unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), body);
        assert_eq!(seen.load(Ordering::Relaxed), body.len() as u64);
        assert!(!part_path(&dest).exists() && !chunks_path(&dest).exists());
    }

    #[tokio::test]
    async fn parallel_download_resumes_from_the_chunk_map() {
        let body: Vec<u8> = (0..200_000u32).map(|i| (i % 253) as u8).collect();
        let url = serve(body.clone(), true).await;
        let d = tempfile::tempdir().unwrap();
        let dest = d.path().join("m.gguf");
        // As if a first run wrote the first half of each of two ranges, then paused.
        let mut m = ChunkMap::plan(body.len() as u64, 2);
        let mut part = vec![0u8; body.len()];
        for c in m.chunks.iter_mut() {
            let half = (c.end - c.start) / 2;
            part[c.start as usize..(c.start + half) as usize].copy_from_slice(&body[c.start as usize..(c.start + half) as usize]);
            c.done = half;
        }
        std::fs::write(part_path(&dest), &part).unwrap();
        std::fs::write(chunks_path(&dest), serde_json::to_string(&m).unwrap()).unwrap();
        assert_eq!(partial_bytes(&dest), body.len() as u64 / 2);
        let progress: Arc<dyn Fn(u64) + Send + Sync> = Arc::new(|_| {});
        download_chunked(&url, &dest, body.len() as u64, Some(&sha(&body)), 2, None, None, Arc::new(AtomicBool::new(false)), progress).await.unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), body);
    }

    #[tokio::test]
    async fn fewer_connections_than_ranges_still_finish_under_the_speed_limit() {
        let body: Vec<u8> = (0..1_000_000u32).map(|i| (i % 251) as u8).collect();
        let url = serve(body.clone(), true).await;
        let d = tempfile::tempdir().unwrap();
        let dest = d.path().join("m.gguf");
        // A map planned with 4 ranges (the old setting), resumed with 1 connection.
        let m = ChunkMap::plan(body.len() as u64, 4);
        std::fs::write(part_path(&dest), vec![0u8; body.len()]).unwrap();
        std::fs::write(chunks_path(&dest), serde_json::to_string(&m).unwrap()).unwrap();
        let progress: Arc<dyn Fn(u64) + Send + Sync> = Arc::new(|_| {});
        let throttle = Arc::new(Throttle::new(2_000_000));
        let t0 = std::time::Instant::now();
        download_chunked(&url, &dest, body.len() as u64, Some(&sha(&body)), 1, None, Some(throttle), Arc::new(AtomicBool::new(false)), progress).await.unwrap();
        // 1 MB at 2 MB/s is half a second, less the quarter-second burst.
        assert!(t0.elapsed().as_secs_f64() >= 0.2, "{:?}", t0.elapsed());
        assert_eq!(std::fs::read(&dest).unwrap(), body);
    }

    #[tokio::test]
    async fn parallel_download_reports_servers_without_ranges_and_bad_hashes() {
        let body = vec![1u8; 5000];
        let url = serve(body.clone(), false).await;
        let d = tempfile::tempdir().unwrap();
        let dest = d.path().join("m.gguf");
        let progress: Arc<dyn Fn(u64) + Send + Sync> = Arc::new(|_| {});
        let e = download_chunked(&url, &dest, 5000, None, 2, None, None, Arc::new(AtomicBool::new(false)), progress.clone()).await.unwrap_err();
        assert!(matches!(e, Error::Http(ref m) if m == "no-range"), "{e}");
        remove_partial(&dest);

        let url = serve(body.clone(), true).await;
        let e = download_chunked(&url, &dest, 5000, Some("00"), 2, None, None, Arc::new(AtomicBool::new(false)), progress).await.unwrap_err();
        assert!(e.to_string().contains("checksum mismatch"));
        assert!(!dest.exists() && !part_path(&dest).exists(), "a bad download is not kept");
    }

    #[tokio::test]
    async fn a_cancelled_parallel_download_keeps_its_partial_file() {
        let body = vec![9u8; 100_000];
        let url = serve(body, true).await;
        let d = tempfile::tempdir().unwrap();
        let dest = d.path().join("m.gguf");
        let progress: Arc<dyn Fn(u64) + Send + Sync> = Arc::new(|_| {});
        let e = download_chunked(&url, &dest, 100_000, None, 2, None, None, Arc::new(AtomicBool::new(true)), progress).await.unwrap_err();
        assert!(e.to_string().contains("paused"));
        assert!(part_path(&dest).exists() && chunks_path(&dest).exists() && !dest.exists());
    }

    /// A gated file: the first server wants the token, then sends the client to another one.
    #[tokio::test]
    async fn a_token_reaches_hugging_face_but_not_its_file_servers() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let body: Vec<u8> = (0..5000u32).map(|i| i as u8).collect();
        let files = serve(body.clone(), true).await;
        let leaked = Arc::new(AtomicBool::new(false));
        let bind = || tokio::net::TcpListener::bind("127.0.0.1:0");
        // Passes requests on to `files`, noting any that still carry the token.
        let cdn = bind().await.unwrap();
        let cdn_url = format!("http://{}/file.gguf", cdn.local_addr().unwrap());
        let (saw, target) = (leaked.clone(), files.trim_start_matches("http://").split('/').next().unwrap().to_string());
        tokio::spawn(async move {
            while let Ok((mut sock, _)) = cdn.accept().await {
                let mut buf = vec![0u8; 4096];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                if String::from_utf8_lossy(&buf[..n]).contains("hf_secret") {
                    saw.store(true, Ordering::Relaxed);
                }
                let mut up = tokio::net::TcpStream::connect(&target).await.unwrap();
                up.write_all(&buf[..n]).await.unwrap();
                let _ = tokio::io::copy(&mut up, &mut sock).await;
            }
        });
        let hub = bind().await.unwrap();
        let hub_url = format!("http://{}/file.gguf", hub.local_addr().unwrap());
        tokio::spawn(async move {
            while let Ok((mut sock, _)) = hub.accept().await {
                let mut buf = vec![0u8; 4096];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                let head = if String::from_utf8_lossy(&buf[..n]).contains("Bearer hf_secret12345") {
                    format!("302 Found\r\nLocation: {cdn_url}")
                } else {
                    "401 Unauthorized".to_string()
                };
                let _ = sock.write_all(format!("HTTP/1.1 {head}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").as_bytes()).await;
            }
        });
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("m.gguf");
        let get = |token| download_chunked(&hub_url, &dest, 5000, None, 2, token, None, Arc::new(AtomicBool::new(false)), Arc::new(|_| {}));
        let e = get(None).await.unwrap_err();
        assert!(e.to_string().contains("sign in to Hugging Face") && !is_retryable(&e), "{e}");
        get(Some("hf_secret12345")).await.unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), body);
        assert!(!leaked.load(Ordering::Relaxed), "the token went to another server");
    }
}
