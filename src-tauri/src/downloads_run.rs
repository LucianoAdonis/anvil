//! The download manager: runs the queue from `anvil_core::downloads`, saves it in the Anvil
//! home, resumes it when the app starts, and sends the whole list to the UI as
//! `downloads://update` events (at most twice a second while bytes flow, at once on a change).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use anvil_core::downloads::{self, DownloadItem, DownloadQueue, DownloadState, SpeedMeter};
use anvil_core::{hardware, hf, Error, Result};
use serde::Deserialize;
use tauri::{AppHandle, Emitter};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Stop {
    Pause,
    Cancel,
}

struct Active {
    flag: Arc<AtomicBool>,
    why: Option<Stop>,
}

pub struct Downloads {
    queue: Mutex<DownloadQueue>,
    path: PathBuf,
    models_dir: PathBuf,
    active: Mutex<HashMap<String, Active>>,
    last_emit: Mutex<Option<Instant>>,
    last_save: Mutex<Option<Instant>>,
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
    pub fn open(queue_path: PathBuf, models_dir: PathBuf) -> Downloads {
        let queue = DownloadQueue::load(&queue_path).unwrap_or_default();
        Downloads {
            queue: Mutex::new(queue),
            path: queue_path,
            models_dir,
            active: Mutex::new(HashMap::new()),
            last_emit: Mutex::new(None),
            last_save: Mutex::new(None),
        }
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
            revision: None,
        };
        self.queue.lock().unwrap().enqueue(item.clone())?;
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

    /// Start queued downloads while there are free slots. Called after every change and when
    /// the app starts (which resumes downloads interrupted by closing Anvil).
    pub fn pump(self: &Arc<Self>, app: &AppHandle) {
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
                let r = me.run(&app, &item, flag).await;
                me.finish(&app, &item, r);
            });
        }
    }

    /// Pin a download to the commit `main` points at when it first starts, and take its SHA-256
    /// and size from the Hugging Face listing when the caller had none (the bundled catalog has
    /// no hashes, and publishers replace files). Offline or refused: the item is left as it was.
    async fn pin(&self, item: &DownloadItem) -> DownloadItem {
        if item.revision.is_some() {
            return item.clone();
        }
        let Ok((commit, listed)) = hf::file_at_main(&item.repo, &item.path, None).await else { return item.clone() };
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

    async fn run(self: &Arc<Self>, app: &AppHandle, item: &DownloadItem, flag: Arc<AtomicBool>) -> Result<()> {
        let item = &self.pin(item).await;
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
                }
            }
            if me.last_save.lock().unwrap().is_none_or(|t| t.elapsed().as_secs() >= 5) {
                me.save();
            }
            me.emit(&app2, false);
        };
        let url = hf::resolve_url_at(&item.repo, item.revision.as_deref(), &item.path);
        let mut total = item.total;
        // A second plan only after the server named the real size.
        for _ in 0..2 {
            if !downloads::use_parallel(total) || (downloads::part_path(&dest).exists() && !downloads::chunks_path(&dest).exists()) {
                break;
            }
            let cb = on_bytes.clone();
            let progress: Arc<dyn Fn(u64) + Send + Sync> = Arc::new(move |done| cb(done, total, downloads::PARALLEL_CONNECTIONS));
            match downloads::download_chunked(&url, &dest, total, item.sha256.as_deref(), downloads::PARALLEL_CONNECTIONS, flag.clone(), progress).await {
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
        hf::download(&item.repo, &item.path, item.revision.as_deref(), &dest, item.sha256.as_deref(), None, &flag, move |p| on_bytes(p.downloaded, p.total, 1)).await
    }

    fn finish(self: &Arc<Self>, app: &AppHandle, item: &DownloadItem, r: Result<()>) {
        let why = self.active.lock().unwrap().remove(&item.id).and_then(|a| a.why);
        {
            let mut q = self.queue.lock().unwrap();
            if let Some(i) = q.get_mut(&item.id) {
                i.speed_bps = 0.0;
                i.eta_s = None;
                i.connections = 0;
                match (&r, why) {
                    (Ok(()), _) => {
                        i.state = DownloadState::Done;
                        i.downloaded = i.total.max(i.downloaded);
                        i.finished_at = Some(chrono::Utc::now().to_rfc3339());
                    }
                    (Err(_), Some(Stop::Pause)) => i.state = DownloadState::Paused,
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
        if r.is_ok() {
            let _ = app.emit("downloads://finished", item.dest.clone());
        }
        self.changed(app);
        self.pump(app);
    }
}
