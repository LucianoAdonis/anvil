//! Engines Anvil installs by downloading one file from the project's own GitHub release:
//! KoboldCpp (a single executable), llamafile (a single executable) and llama-swap (an archive
//! with one executable). Each version lands in `<engines>/<folder>/<tag>/<exe>` under the user's
//! Anvil folder, next to the others (`kept`), so no admin rights are needed and nothing outside
//! Anvil's folder changes.
//!
//! Asset names, checked against each project's latest release on 2026-11-30:
//! - LostRuins/koboldcpp v1.125.1: `koboldcpp.exe` (CUDA), `koboldcpp-nocuda.exe`,
//!   `koboldcpp-oldpc.exe`, `koboldcpp-linux-x64`, `koboldcpp-linux-x64-nocuda`,
//!   `koboldcpp-linux-x64-oldpc`, `koboldcpp-mac-arm64`. No checksum file is published.
//! - mozilla-ai/llamafile 0.10.6: `llamafile-0.10.6` (one APE binary for every OS; Windows needs
//!   the `.exe` name, and runs only files under 4 GB, so weights stay outside it),
//!   `llamafile-0.10.6-thin`, `llamafile-0.10.6.zip`, `whisperfile-*` and others. No checksum file.
//! - mostlygeek/llama-swap v278: `llama-swap_278_{linux,darwin}_{amd64,arm64}.tar.gz`,
//!   `llama-swap_278_windows_amd64.zip`, `llama-swap_278_checksums.txt` (SHA-256).
//!
//! Downloads come over HTTPS from GitHub, their size must match what the release lists, each
//! file is checked against the SHA-256 digest GitHub records for it (when listed), and
//! llama-swap's archive is also checked against its own SHA-256 sums file. A file with neither
//! is refused (`install::verify_asset`).

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use super::install::{self, GpuVendor, Os, ReleaseAsset};
use super::{kept, EngineKind};
use crate::{Error, Result};

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ReleaseSource {
    /// GitHub `owner/name`.
    pub repo: &'static str,
    /// Folder under the Anvil engines folder.
    pub folder: &'static str,
    /// Executable name, without `.exe`.
    pub exe: &'static str,
}

pub fn release_source(kind: EngineKind) -> Option<ReleaseSource> {
    match kind {
        EngineKind::KoboldCpp => Some(ReleaseSource { repo: "LostRuins/koboldcpp", folder: "koboldcpp", exe: "koboldcpp" }),
        EngineKind::Llamafile => Some(ReleaseSource { repo: "mozilla-ai/llamafile", folder: "llamafile", exe: "llamafile" }),
        EngineKind::LlamaSwap => Some(ReleaseSource { repo: "mostlygeek/llama-swap", folder: "llama-swap", exe: "llama-swap" }),
        _ => None,
    }
}

pub(crate) fn exe_name(name: &str, os: Os) -> String {
    if os == Os::Windows { format!("{name}.exe") } else { name.to_string() }
}

/// Where the single copy Anvil kept up to 0.7 lives (`kept` lists it with the newer ones).
pub fn installed_path(engines_dir: &Path, kind: EngineKind, os: Os) -> Option<PathBuf> {
    let src = release_source(kind)?;
    Some(engines_dir.join(src.folder).join(exe_name(src.exe, os)))
}

/// `x86_64` or `aarch64` (as in `std::env::consts::ARCH`).
pub fn is_arm(arch: &str) -> bool {
    matches!(arch, "aarch64" | "arm64")
}

/// The release file for this machine, or `None` when the project builds none for it.
/// - KoboldCpp: Windows x64 `koboldcpp.exe` with an NVIDIA GPU, else `koboldcpp-nocuda.exe`;
///   Linux x64 `koboldcpp-linux-x64` with NVIDIA, else `koboldcpp-linux-x64-nocuda`;
///   macOS arm64 `koboldcpp-mac-arm64`. Nothing for Intel Macs or ARM Windows/Linux.
/// - llamafile: `llamafile-<version>` (not `-thin`, not the zip); x64 or arm64 except Windows,
///   which is x64 only.
/// - llama-swap: `llama-swap_<v>_<windows|darwin|linux>_<amd64|arm64>.<zip|tar.gz>`; Windows is
///   amd64 only.
pub fn choose_asset(kind: EngineKind, assets: &[ReleaseAsset], os: Os, gpu: GpuVendor, arch: &str) -> Option<ReleaseAsset> {
    let arm = is_arm(arch);
    let named = |n: &str| assets.iter().find(|a| a.name == n).cloned();
    match kind {
        EngineKind::KoboldCpp => match (os, arm) {
            (Os::Windows, false) => named(if gpu == GpuVendor::Nvidia { "koboldcpp.exe" } else { "koboldcpp-nocuda.exe" }),
            (Os::Linux, false) => named(if gpu == GpuVendor::Nvidia { "koboldcpp-linux-x64" } else { "koboldcpp-linux-x64-nocuda" }),
            (Os::Macos, true) => named("koboldcpp-mac-arm64"),
            _ => None,
        },
        EngineKind::Llamafile => {
            if os == Os::Windows && arm {
                return None;
            }
            assets
                .iter()
                .find(|a| {
                    a.name.strip_prefix("llamafile-").is_some_and(|v| !v.is_empty() && v.chars().all(|c| c.is_ascii_digit() || c == '.'))
                })
                .cloned()
        }
        EngineKind::LlamaSwap => {
            let (os_s, ext) = match os {
                Os::Windows if !arm => ("windows", ".zip"),
                Os::Windows => return None,
                Os::Macos => ("darwin", ".tar.gz"),
                Os::Linux => ("linux", ".tar.gz"),
            };
            let suffix = format!("_{os_s}_{}{ext}", if arm { "arm64" } else { "amd64" });
            assets.iter().find(|a| a.name.starts_with("llama-swap_") && a.name.ends_with(&suffix)).cloned()
        }
        _ => None,
    }
}

/// The checksum file in a release, when the project publishes one.
pub fn checksum_asset(assets: &[ReleaseAsset]) -> Option<ReleaseAsset> {
    assets.iter().find(|a| a.name.ends_with("checksums.txt") || a.name == "SHA256SUMS.txt").cloned()
}

/// How [`install_release`] goes about it.
#[derive(Clone, Copy, Default)]
pub struct InstallOptions<'a> {
    /// A release tag; the latest release when `None`.
    pub tag: Option<&'a str>,
    /// Download it next to the others and keep starting the version in use.
    pub keep_current: bool,
    /// The app's download speed limit.
    pub throttle: Option<&'a crate::downloads::Throttle>,
}

/// Download, check and place one version of the engine in `<engines>/<folder>/<tag>`, next to
/// the ones already there, and switch to it (unless `keep_current`). A version that is already
/// on disk is not downloaded again. `progress` gets one line per step. Returns the release tag.
pub async fn install_release(
    engines_dir: &Path,
    kind: EngineKind,
    (os, gpu, arch): (Os, GpuVendor, &str),
    opts: InstallOptions<'_>,
    cancel: &AtomicBool,
    progress: impl Fn(String),
) -> Result<String> {
    let src = release_source(kind).ok_or_else(|| Error::Invalid(format!("{} is not installed from a release file", kind.display_name())))?;
    let elsewhere = install::versions_elsewhere(kind, engines_dir);
    // Decided before the download: what is in use now, to go back to.
    let in_use = kept::list(engines_dir, kind, os, &elsewhere).into_iter().find(|v| v.in_use).map(|v| v.id);
    let finish = |tag: &str| {
        let id = in_use.as_deref().filter(|_| opts.keep_current).unwrap_or(tag);
        kept::set_active(engines_dir, kind, os, &elsewhere, id).map(|_| tag.to_string())
    };
    if let Some(tag) = opts.tag.filter(|t| kept::has(engines_dir, kind, os, t)) {
        progress(format!("{} {tag} is already on this computer", kind.display_name()));
        return finish(tag);
    }
    let release = match opts.tag {
        Some(tag) => {
            progress(format!("Reading {} {tag} from github.com/{}", kind.display_name(), src.repo));
            install::release_by_tag(src.repo, tag).await?
        }
        None => {
            progress(format!("Reading the latest {} release from github.com/{}", kind.display_name(), src.repo));
            install::latest_github_release(src.repo).await?
        }
    };
    if kept::has(engines_dir, kind, os, &release.tag) {
        progress(format!("{} {} is already on this computer", kind.display_name(), release.tag));
        return finish(&release.tag);
    }
    let asset = choose_asset(kind, &release.assets, os, gpu, arch)
        .ok_or_else(|| Error::Other(format!("{} {} has no build for this machine", kind.display_name(), release.tag)))?;
    install::check_room(engines_dir, asset.size)?;
    let bytes = install::fetch_asset(&asset, opts.throttle, cancel, &progress).await?;
    // GitHub records a SHA-256 for every release file (2025 on), so KoboldCpp and llamafile,
    // which publish no checksum file, are checked too. A file with no checksum at all is refused.
    let sums = match checksum_asset(&release.assets) {
        Some(sums) => {
            let client = crate::downloads::download_client()?;
            Some((sums.name.clone(), client.get(&sums.url).send().await?.error_for_status()?.text().await?))
        }
        None => None,
    };
    for line in install::verify_asset(&asset, &bytes, sums.as_ref().map(|(n, t)| (n.as_str(), t.as_str())))? {
        progress(line);
    }
    let target = place(engines_dir, kind, os, &release.tag, &asset.name, &bytes)?;
    progress(format!("Installed {} {} at {}", kind.display_name(), release.tag, target.display()));
    finish(&release.tag)
}

/// Unpack a checked download into `<engines>/<folder>/<tag>`, through a staging folder so a
/// failure leaves nothing that looks like a version. Returns the executable.
fn place(engines_dir: &Path, kind: EngineKind, os: Os, tag: &str, asset: &str, bytes: &[u8]) -> Result<PathBuf> {
    let src = release_source(kind).ok_or_else(|| Error::Invalid(format!("{} is not installed from a release file", kind.display_name())))?;
    let (staging, dir) = kept::install_dirs(engines_dir, kind, tag)?;
    let _ = std::fs::remove_dir_all(&staging);
    let unpack = || -> Result<()> {
        let ready = staging.join("ready");
        std::fs::create_dir_all(&ready)?;
        let exe = ready.join(exe_name(src.exe, os));
        if asset.ends_with(".zip") || asset.ends_with(".tar.gz") {
            let archive = staging.join(asset);
            std::fs::write(&archive, bytes)?;
            let files = staging.join("files");
            install::extract_archive(&archive, &files)?;
            let found = install::find_binary_dir(&files, src.exe)
                .and_then(|d| [exe_name(src.exe, os), src.exe.to_string()].into_iter().map(|n| d.join(n)).find(|p| p.is_file()))
                .ok_or_else(|| Error::Other(format!("{} not found in {asset}", src.exe)))?;
            std::fs::rename(&found, &exe)?;
        } else {
            std::fs::write(&exe, bytes)?;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755))?;
        }
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::rename(&ready, &dir)?;
        Ok(())
    };
    let r = unpack();
    let _ = std::fs::remove_dir_all(&staging);
    r.map(|_| dir.join(exe_name(src.exe, os)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assets(names: &[&str]) -> Vec<ReleaseAsset> {
        names.iter().map(|n| ReleaseAsset { name: n.to_string(), url: format!("https://example.invalid/{n}"), size: 1, digest: None }).collect()
    }

    #[test]
    fn koboldcpp_assets() {
        let a = assets(&[
            "koboldcpp.exe", "koboldcpp-nocuda.exe", "koboldcpp-oldpc.exe", "koboldcpp-linux-x64",
            "koboldcpp-linux-x64-nocuda", "koboldcpp-linux-x64-oldpc", "koboldcpp-mac-arm64",
        ]);
        let pick = |os, gpu, arch| choose_asset(EngineKind::KoboldCpp, &a, os, gpu, arch).map(|x| x.name);
        assert_eq!(pick(Os::Windows, GpuVendor::Nvidia, "x86_64").as_deref(), Some("koboldcpp.exe"));
        assert_eq!(pick(Os::Windows, GpuVendor::Amd, "x86_64").as_deref(), Some("koboldcpp-nocuda.exe"));
        assert_eq!(pick(Os::Linux, GpuVendor::Nvidia, "x86_64").as_deref(), Some("koboldcpp-linux-x64"));
        assert_eq!(pick(Os::Linux, GpuVendor::None, "x86_64").as_deref(), Some("koboldcpp-linux-x64-nocuda"));
        assert_eq!(pick(Os::Macos, GpuVendor::Apple, "aarch64").as_deref(), Some("koboldcpp-mac-arm64"));
        assert_eq!(pick(Os::Macos, GpuVendor::None, "x86_64"), None, "no Intel Mac build");
        assert_eq!(pick(Os::Windows, GpuVendor::None, "aarch64"), None);
    }

    #[test]
    fn llamafile_assets() {
        let a = assets(&["llamafile-0.10.6-thin", "llamafile-0.10.6.zip", "whisperfile-0.10.6", "llamafile-0.10.6", "zipalign-0.10.6"]);
        let pick = |os, arch| choose_asset(EngineKind::Llamafile, &a, os, GpuVendor::None, arch).map(|x| x.name);
        assert_eq!(pick(Os::Windows, "x86_64").as_deref(), Some("llamafile-0.10.6"));
        assert_eq!(pick(Os::Macos, "aarch64").as_deref(), Some("llamafile-0.10.6"));
        assert_eq!(pick(Os::Windows, "aarch64"), None);
    }

    #[test]
    fn llama_swap_assets() {
        let a = assets(&[
            "llama-swap_278_checksums.txt", "llama-swap_278_darwin_amd64.tar.gz", "llama-swap_278_darwin_arm64.tar.gz",
            "llama-swap_278_freebsd_amd64.tar.gz", "llama-swap_278_linux_amd64.tar.gz", "llama-swap_278_linux_arm64.tar.gz",
            "llama-swap_278_windows_amd64.zip",
        ]);
        let pick = |os, arch| choose_asset(EngineKind::LlamaSwap, &a, os, GpuVendor::Nvidia, arch).map(|x| x.name);
        assert_eq!(pick(Os::Windows, "x86_64").as_deref(), Some("llama-swap_278_windows_amd64.zip"));
        assert_eq!(pick(Os::Macos, "aarch64").as_deref(), Some("llama-swap_278_darwin_arm64.tar.gz"));
        assert_eq!(pick(Os::Linux, "x86_64").as_deref(), Some("llama-swap_278_linux_amd64.tar.gz"));
        assert_eq!(pick(Os::Windows, "aarch64"), None);
        assert_eq!(checksum_asset(&a).unwrap().name, "llama-swap_278_checksums.txt");
        assert_eq!(checksum_asset(&assets(&["koboldcpp.exe"])), None);
    }

    #[test]
    fn install_paths() {
        let d = Path::new("/a/engines");
        assert_eq!(installed_path(d, EngineKind::KoboldCpp, Os::Windows).unwrap(), d.join("koboldcpp").join("koboldcpp.exe"));
        assert_eq!(installed_path(d, EngineKind::LlamaSwap, Os::Linux).unwrap(), d.join("llama-swap").join("llama-swap"));
        assert_eq!(installed_path(d, EngineKind::Vllm, Os::Linux), None);
        assert_eq!(release_source(EngineKind::Llamafile).unwrap().repo, "mozilla-ai/llamafile");
    }

    #[test]
    fn versions_are_placed_side_by_side() {
        let d = tempfile::tempdir().unwrap();
        let e = d.path();
        let old = place(e, EngineKind::KoboldCpp, Os::Linux, "v1.120", "koboldcpp-linux-x64", b"old").unwrap();
        let new = place(e, EngineKind::KoboldCpp, Os::Linux, "v1.125.1", "koboldcpp-linux-x64", b"new").unwrap();
        assert_eq!((std::fs::read(&old).unwrap(), std::fs::read(&new).unwrap()), (b"old".to_vec(), b"new".to_vec()));
        assert_eq!(kept::list(e, EngineKind::KoboldCpp, Os::Linux, &kept::Elsewhere::default()).len(), 2);
        assert!(kept::has(e, EngineKind::KoboldCpp, Os::Linux, "v1.120"));
        assert!(place(e, EngineKind::LlamaSwap, Os::Linux, "v1", "llama-swap_1_linux_amd64.tar.gz", b"not an archive").is_err());
        assert_eq!(std::fs::read_dir(e.join("llama-swap")).unwrap().count(), 0, "a failed install leaves nothing");
    }
}
