//! The download manager: runs the queue from `anvil_core::downloads`, saves it in the Anvil
//! home, resumes it when the app starts, and sends the whole list to the UI as
//! `downloads://update` events (at most twice a second while bytes flow, at once on a change).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use anvil_core::downloads::{self, DownloadItem, DownloadQueue, DownloadSettings, DownloadState, SpeedMeter, Throttle};
use anvil_core::secrets::KeyStore;
use anvil_core::{hardware, hf, Error, Result};
use serde::Deserialize;
use tauri::{AppHandle, Emitter};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Stop {
    Pause,
    Cancel,
    /// A benchmark started: back to the queue, to start again when it ends.
    Hold,
}

/// Seconds the queue keeps waiting after a benchmark ends, so the next run of a benchmark
/// queue starts before the downloads do.
const RELEASE_AFTER_S: u64 = 10;

struct Active {
    flag: Arc<AtomicBool>,
    why: Option<Stop>,
}

pub struct Downloads {
    queue: Mutex<DownloadQueue>,
    path: PathBuf,
    models_dir: PathBuf,
    /// Holds the Hugging Face token, when the user signed in.
    keys: KeyStore,
    active: Mutex<HashMap<String, Active>>,
    last_emit: Mutex<Option<Instant>>,
    last_save: Mutex<Option<Instant>>,
    /// Settings, Downloads: speed limit, connections, files at once, retries.
    net: Mutex<DownloadSettings>,
    /// The speed limit shared by every running download.
    throttle: Arc<Throttle>,
    /// A benchmark runs (Settings, Downloads: pause during benchmarks): nothing starts.
    held: AtomicBool,
    /// Counts holds, so a release only lets go when no newer benchmark started meanwhile.
    hold_gen: AtomicU64,
}

#[derive(Deserialize)]
pub struct EnqueueRequest {
    pub repo: String,
    pub path: String,
    pub sha256: Option<String>,
    /// Expected size in bytes (from the repo listing), 0 or absent when unknown.
    pub size: Option<u64>,
    /// One file of an MLX model folder: kept at its path inside the repo under
    /// `<models>/mlx/<owner>/<name>/` (`library::mlx::dest_for`) instead of the GGUF layout.
    #[serde(default)]
    pub mlx: bool,
}

impl Downloads {
    pub fn open(queue_path: PathBuf, models_dir: PathBuf, keys: KeyStore, net: DownloadSettings) -> Downloads {
        let mut queue = DownloadQueue::load(&queue_path).unwrap_or_default();
        queue.max_active = net.max_active();
        Downloads {
            throttle: Arc::new(Throttle::new(net.limit_bytes_per_s())),
            net: Mutex::new(net),
            queue: Mutex::new(queue),
            path: queue_path,
            models_dir,
            keys,
            active: Mutex::new(HashMap::new()),
            last_emit: Mutex::new(None),
            last_save: Mutex::new(None),
            held: AtomicBool::new(false),
            hold_gen: AtomicU64::new(0),
        }
    }

    /// New download settings (Settings saved): the speed limit applies at once to running
    /// downloads, files at once to the queue now, connections from the next start or retry.
    pub fn apply_settings(self: &Arc<Self>, app: &AppHandle, net: DownloadSettings) {
        self.throttle.set_rate(net.limit_bytes_per_s());
        self.queue.lock().unwrap().max_active = net.max_active();
        *self.net.lock().unwrap() = net;
        self.changed(app);
        self.pump(app);
    }

    /// The speed limit from Settings, for downloads outside the queue (engines).
    pub fn throttle(&self) -> Arc<Throttle> {
        self.throttle.clone()
    }

    pub fn list(&self) -> Vec<DownloadItem> {
        self.queue.lock().unwrap().items.clone()
    }

    fn save(&self) {
        let _ = self.queue.lock().unwrap().save(&self.path);
        *self.last_save.lock().unwrap() = Some(Instant::now());
    }

    fn emit(&self, app: &AppHandle, force: bool) {
        let mut last = self.last_emit.lock().unwrap();
        if !force && last.is_some_and(|t| t.elapsed().as_millis() < 500) {
            return;
        }
        *last = Some(Instant::now());
        drop(last);
        let _ = app.emit("downloads://update", self.list());
    }

    fn changed(&self, app: &AppHandle) {
        self.save();
        self.emit(app, true);
    }

    /// Room for `extra` more bytes on the drive of `dest`, counting every unfinished download
    /// already queued for that drive.
    fn space_for(&self, dest: &Path, extra: u64, skip_id: Option<&str>) -> Result<()> {
        let disks = hardware::disks();
        let disk = downloads::disk_for(&disks, dest);
        let pending = {
            let q = self.queue.lock().unwrap();
            q.pending_bytes(|i| {
                Some(i.id.as_str()) != skip_id && downloads::disk_for(&disks, Path::new(&i.dest)).map(|d| &d.mount) == disk.map(|d| &d.mount)
            })
        };
        let check = downloads::check_space(pending + extra, disk, downloads::DISK_RESERVE);
        if check.ok { Ok(()) } else { Err(Error::Invalid(check.message())) }
    }

    /// Add a file to the queue (after a disk-space check) and start it when a slot is free.
    pub fn enqueue(self: &Arc<Self>, app: &AppHandle, req: EnqueueRequest) -> Result<DownloadItem> {
        let dest = if req.mlx {
            anvil_core::library::mlx::dest_for(&self.models_dir, &req.repo, &req.path)?
        } else {
            downloads::dest_for(&self.models_dir, &req.repo, &req.path)?
        };
        if dest.exists() {
            return Err(Error::Invalid(format!("{} is already in the library", dest.display())));
        }
        let total = req.size.unwrap_or(0);
        let have = downloads::partial_bytes(&dest);
        self.space_for(&dest, total.saturating_sub(have), None)?;
        let item = DownloadItem {
            id: uuid::Uuid::new_v4().simple().to_string()[..12].to_string(),
            repo: req.repo,
            path: req.path,
            dest: dest.display().to_string(),
            sha256: req.sha256,
            total,
            downloaded: have,
            state: DownloadState::Queued,
            error: None,
            added_at: chrono::Utc::now().to_rfc3339(),
            finished_at: None,
            speed_bps: 0.0,
            eta_s: None,
            connections: 0,
            notice: None,
            revision: None,
        };
        {
            let mut q = self.queue.lock().unwrap();
            q.enqueue(item.clone())?;
            if self.held.load(Ordering::Relaxed) {
                q.mark_held();
            }
        }
        self.changed(app);
        self.pump(app);
        Ok(item)
    }

    fn stop_active(&self, id: &str, why: Stop) {
        if let Some(a) = self.active.lock().unwrap().get_mut(id) {
            a.why = Some(why);
            a.flag.store(true, Ordering::Relaxed);
        }
    }

    pub fn pause(self: &Arc<Self>, app: &AppHandle, id: &str) -> Result<()> {
        self.queue.lock().unwrap().pause(id)?;
        self.stop_active(id, Stop::Pause);
        self.changed(app);
        self.pump(app);
        Ok(())
    }

    pub fn resume(self: &Arc<Self>, app: &AppHandle, id: &str) -> Result<()> {
        self.queue.lock().unwrap().resume(id)?;
        self.changed(app);
        self.pump(app);
        Ok(())
    }

    /// Cancel a download and delete its partial file (Anvil's temporary file, never a model).
    pub fn cancel(self: &Arc<Self>, app: &AppHandle, id: &str) -> Result<()> {
        let dest = {
            let mut q = self.queue.lock().unwrap();
            q.cancel(id)?;
            q.get(id).map(|i| PathBuf::from(&i.dest))
        };
        let running = self.active.lock().unwrap().contains_key(id);
        self.stop_active(id, Stop::Cancel);
        if !running {
            if let Some(d) = dest {
                downloads::remove_partial(&d);
            }
        }
        self.changed(app);
        self.pump(app);
        Ok(())
    }

    pub fn remove(&self, app: &AppHandle, id: &str) -> Result<()> {
        self.queue.lock().unwrap().remove(id)?;
        self.changed(app);
        Ok(())
    }

    pub fn clear_finished(&self, app: &AppHandle) {
        self.queue.lock().unwrap().clear_finished();
        self.changed(app);
    }

    /// A benchmark started: stop running downloads (their partial files are kept) and keep the
    /// queue waiting until [`release`](Self::release). Off in Settings: nothing changes.
    pub fn hold(self: &Arc<Self>, app: &AppHandle) {
        if !self.net.lock().unwrap().pause_during_bench {
            return;
        }
        self.hold_gen.fetch_add(1, Ordering::SeqCst);
        if self.held.swap(true, Ordering::SeqCst) {
            return;
        }
        let running: Vec<String> = self.active.lock().unwrap().keys().cloned().collect();
        for id in &running {
            self.stop_active(id, Stop::Hold);
        }
        self.queue.lock().unwrap().mark_held();
        if !running.is_empty() {
            log::info!("held {} download(s) while a benchmark runs", running.len());
        }
        self.changed(app);
    }

    /// The benchmark ended: start the queue again after `RELEASE_AFTER_S`, unless another
    /// benchmark started in the meantime (a benchmark queue moving to its next run).
    pub fn release(self: &Arc<Self>, app: &AppHandle) {
        if !self.held.load(Ordering::SeqCst) {
            return;
        }
        let ticket = self.hold_gen.load(Ordering::SeqCst);
        let me = self.clone();
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(RELEASE_AFTER_S)).await;
            if me.hold_gen.load(Ordering::SeqCst) != ticket || !me.held.swap(false, Ordering::SeqCst) {
                return;
            }
            me.queue.lock().unwrap().clear_held();
            me.changed(&app);
            me.pump(&app);
        });
    }

    /// Start queued downloads while there are free slots. Called after every change and when
    /// the app starts (which resumes downloads interrupted by closing Anvil). Nothing starts
    /// while a benchmark holds the queue.
    pub fn pump(self: &Arc<Self>, app: &AppHandle) {
        if self.held.load(Ordering::SeqCst) {
            return;
        }
        let ids = self.queue.lock().unwrap().next_to_start();
        for id in ids {
            let item = {
                let mut q = self.queue.lock().unwrap();
                let Some(i) = q.get_mut(&id) else { continue };
                i.state = DownloadState::Running;
                i.error = None;
                i.clone()
            };
            let flag = Arc::new(AtomicBool::new(false));
            self.active.lock().unwrap().insert(id.clone(), Active { flag: flag.clone(), why: None });
            self.changed(app);
            let me = self.clone();
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let r = me.run_with_retries(&app, &item, flag).await;
                me.finish(&app, &item, r);
            });
        }
    }

    /// Pin a download to the commit `main` points at when it first starts, and take its SHA-256
    /// and size from the Hugging Face listing when the caller had none (the bundled catalog has
    /// no hashes, and publishers replace files). Offline or refused: the item is left as it was.
    async fn pin(&self, item: &DownloadItem, token: Option<&str>) -> DownloadItem {
        if item.revision.is_some() {
            return item.clone();
        }
        let Ok((commit, listed)) = hf::file_at_main(&item.repo, &item.path, token).await else { return item.clone() };
        let mut q = self.queue.lock().unwrap();
        let Some(i) = q.get_mut(&item.id) else { return item.clone() };
        i.revision = Some(commit);
        if let Some(f) = listed {
            if i.sha256.is_none() {
                i.sha256 = f.sha256.filter(|s| s.len() == 64);
            }
            if f.size > 0 && f.size != i.total {
                i.total = f.size;
            }
        }
        i.clone()
    }

    /// `run`, and when the connection drops or stalls (a router that stops forwarding, Wi-Fi
    /// that comes back), wait and resume from the partial file instead of failing, with pauses
    /// that grow (`downloads::retry_delay`). Progress since the last try resets the count, so
    /// only a connection that stays dead gives up.
    async fn run_with_retries(self: &Arc<Self>, app: &AppHandle, item: &DownloadItem, flag: Arc<AtomicBool>) -> Result<()> {
        let mut attempt = 0usize;
        let mut last_seen = item.downloaded;
        loop {
            // The queue's copy: `run` pins the revision and size on the first try.
            let current = self.queue.lock().unwrap().get(&item.id).cloned().unwrap_or_else(|| item.clone());
            let r = self.run(app, &current, flag.clone()).await;
            let Err(e) = &r else { return r };
            let auto = self.net.lock().unwrap().auto_retry;
            if flag.load(Ordering::Relaxed) || !auto || !downloads::is_retryable(e) {
                return r;
            }
            let now = self.queue.lock().unwrap().get(&item.id).map(|i| i.downloaded).unwrap_or(0);
            if now > last_seen {
                attempt = 0;
                last_seen = now;
            }
            let Some(delay) = downloads::retry_delay(attempt) else { return r };
            attempt += 1;
            log::warn!("download {} lost its connection ({e}); retry {attempt} in {}s", item.path, delay.as_secs());
            let tries = downloads::RETRY_DELAYS_S.len();
            for left in (1..=delay.as_secs()).rev() {
                if let Some(i) = self.queue.lock().unwrap().get_mut(&item.id) {
                    i.speed_bps = 0.0;
                    i.eta_s = None;
                    i.notice = Some(format!("Connection lost. Retrying in {left} s (try {attempt} of {tries}). {e}"));
                }
                self.emit(app, true);
                tokio::time::sleep(std::time::Duration::from_secs(1)).await;
                if flag.load(Ordering::Relaxed) {
                    return Err(Error::Other("download paused".into()));
                }
            }
            if let Some(i) = self.queue.lock().unwrap().get_mut(&item.id) {
                i.notice = Some(format!("Resuming (try {attempt} of {tries})."));
            }
            self.emit(app, true);
        }
    }

    async fn run(self: &Arc<Self>, app: &AppHandle, item: &DownloadItem, flag: Arc<AtomicBool>) -> Result<()> {
        let token = self.keys.get(hf::HF);
        let token = token.as_deref();
        let item = &self.pin(item, token).await;
        self.save();
        let dest = PathBuf::from(&item.dest);
        if downloads::suspicious_partial(&dest, item.total, item.sha256.is_some()) {
            downloads::remove_partial(&dest);
        }
        let have = downloads::partial_bytes(&dest);
        self.space_for(&dest, item.total.saturating_sub(have), Some(&item.id))?;
        let started = Instant::now();
        let meter = Arc::new(Mutex::new(SpeedMeter::default()));
        let me = self.clone();
        let app2 = app.clone();
        let id = item.id.clone();
        let total_hint = item.total;
        let on_bytes = move |done: u64, total: u64, connections: u32| {
            let t = started.elapsed().as_secs_f64();
            let (speed, eta) = {
                let mut m = meter.lock().unwrap();
                m.sample(t, done);
                (m.bytes_per_s(), m.eta(total.max(total_hint).saturating_sub(done)))
            };
            {
                let mut q = me.queue.lock().unwrap();
                if let Some(i) = q.get_mut(&id) {
                    i.downloaded = done;
                    if total > 0 {
                        i.total = total;
                    }
                    i.speed_bps = speed;
                    i.eta_s = eta;
                    i.connections = connections;
                    if done > 0 && i.notice.as_deref().is_some_and(|n| n.starts_with("Resuming")) {
                        i.notice = None;
                    }
                }
            }
            if me.last_save.lock().unwrap().is_none_or(|t| t.elapsed().as_secs() >= 5) {
                me.save();
            }
            me.emit(&app2, false);
        };
        let url = hf::resolve_url_at(&item.repo, item.revision.as_deref(), &item.path);
        let connections = self.net.lock().unwrap().connections();
        let mut total = item.total;
        // A second plan only after the server named the real size.
        for _ in 0..2 {
            let resumes_ranges = downloads::chunks_path(&dest).exists();
            if !downloads::use_parallel(total) || (connections < 2 && !resumes_ranges) || (downloads::part_path(&dest).exists() && !resumes_ranges) {
                break;
            }
            let cb = on_bytes.clone();
            let progress: Arc<dyn Fn(u64) + Send + Sync> = Arc::new(move |done| cb(done, total, connections));
            match downloads::download_chunked(&url, &dest, total, item.sha256.as_deref(), connections, token, Some(self.throttle.clone()), flag.clone(), progress).await {
                Err(Error::Http(m)) if m == "no-range" => {
                    downloads::remove_partial(&dest);
                    break;
                }
                Err(e) if downloads::size_changed(&e).is_some() && !flag.load(Ordering::Relaxed) => {
                    // The listing was stale: plan again with the size the server gave.
                    total = downloads::size_changed(&e).unwrap_or(total);
                    downloads::remove_partial(&dest);
                    if let Some(i) = self.queue.lock().unwrap().get_mut(&item.id) {
                        i.total = total;
                        i.downloaded = 0;
                    }
                    self.save();
                }
                other => return other,
            }
        }
        hf::download(&item.repo, &item.path, item.revision.as_deref(), &dest, item.sha256.as_deref(), token, Some(&self.throttle), &flag, move |p| on_bytes(p.downloaded, p.total, 1)).await
    }

    fn finish(self: &Arc<Self>, app: &AppHandle, item: &DownloadItem, r: Result<()>) {
        let why = self.active.lock().unwrap().remove(&item.id).and_then(|a| a.why);
        {
            let mut q = self.queue.lock().unwrap();
            if let Some(i) = q.get_mut(&item.id) {
                i.speed_bps = 0.0;
                i.eta_s = None;
                i.connections = 0;
                i.notice = None;
                match (&r, why) {
                    (Ok(()), _) => {
                        i.state = DownloadState::Done;
                        i.downloaded = i.total.max(i.downloaded);
                        i.finished_at = Some(chrono::Utc::now().to_rfc3339());
                    }
                    (Err(_), Some(Stop::Pause)) => i.state = DownloadState::Paused,
                    (Err(_), Some(Stop::Hold)) => {}
                    (Err(_), Some(Stop::Cancel)) => i.state = DownloadState::Cancelled,
                    (Err(e), None) => {
                        i.state = DownloadState::Failed;
                        i.error = Some(e.to_string());
                    }
                }
            }
        }
        if why == Some(Stop::Cancel) {
            downloads::remove_partial(Path::new(&item.dest));
        }
        if why == Some(Stop::Hold) && r.is_err() {
            self.queue.lock().unwrap().requeue_held(&item.id);
        }
        if r.is_ok() {
            let _ = app.emit("downloads://finished", item.dest.clone());
        }
        self.changed(app);
        self.pump(app);
    }
}
