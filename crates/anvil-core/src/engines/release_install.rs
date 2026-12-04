//! Engines Anvil installs by downloading one file from the project's own GitHub release:
//! KoboldCpp (a single executable), llamafile (a single executable) and llama-swap (an archive
//! with one executable). Each version lands in `<engines>/<folder>/<tag>/<exe>` under the user's
//! Anvil folder, next to the versions installed before it (see `builds`), so no admin rights are
//! needed, nothing outside Anvil's folder changes, and an update can be rolled back.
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
//! llama-swap's archive is also checked against its own SHA-256 sums file.

use std::path::{Path, PathBuf};

use super::install::{self, GpuVendor, Os, ReleaseAsset};
use super::builds;
use super::EngineKind;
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

fn exe_name(name: &str, os: Os) -> String {
    if os == Os::Windows { format!("{name}.exe") } else { name.to_string() }
}

/// Where the executable lived before Anvil kept versions side by side (still found and listed).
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

/// Download, check and place the engine: the release `tag` when given, else the latest one.
/// Each version gets its own folder next to the earlier ones (`builds`), so an update never
/// removes the version that worked. `progress` gets one line per step. Returns the release tag.
pub async fn install_release(engines_dir: &Path, kind: EngineKind, tag: Option<&str>, os: Os, gpu: GpuVendor, arch: &str, progress: impl Fn(String)) -> Result<String> {
    use sha2::{Digest, Sha256};
    let src = release_source(kind).ok_or_else(|| Error::Invalid(format!("{} is not installed from a release file", kind.display_name())))?;
    match tag {
        Some(t) => progress(format!("Reading the {} release {t} from github.com/{}", kind.display_name(), src.repo)),
        None => progress(format!("Reading the latest {} release from github.com/{}", kind.display_name(), src.repo)),
    }
    let release = install::engine_release(src.repo, tag).await?;
    let asset = choose_asset(kind, &release.assets, os, gpu, arch)
        .ok_or_else(|| Error::Other(format!("{} {} has no build for this machine", kind.display_name(), release.tag)))?;
    let client = reqwest::Client::builder().user_agent("anvil-app").build()?;
    progress(format!("Downloading {} ({:.0} MB)", asset.name, asset.size as f64 / 1e6));
    let bytes = client.get(&asset.url).send().await?.error_for_status()?.bytes().await?;
    if asset.size > 0 && bytes.len() as u64 != asset.size {
        return Err(Error::Invalid(format!("{} is {} bytes; the release lists {}", asset.name, bytes.len(), asset.size)));
    }
    // GitHub records a SHA-256 for every release file (2025 on), so KoboldCpp and llamafile,
    // which publish no checksum file, are checked too.
    if let Some(expected) = asset.digest.as_deref().and_then(install::sha256_of_digest) {
        let got = format!("{:x}", Sha256::digest(&bytes));
        if got != expected {
            return Err(Error::Invalid(format!("{} checksum mismatch: GitHub lists {expected}, got {got}", asset.name)));
        }
        progress(format!("SHA-256 matches the digest GitHub lists for {}", asset.name));
    }
    if let Some(sums) = checksum_asset(&release.assets) {
        let text = client.get(&sums.url).send().await?.error_for_status()?.text().await?;
        let expected = install::checksum_for(&text, &asset.name).ok_or_else(|| Error::Other(format!("{} is not listed in {}", asset.name, sums.name)))?;
        let got = format!("{:x}", Sha256::digest(&bytes));
        if got != expected {
            return Err(Error::Invalid(format!("{} checksum mismatch: expected {expected}, got {got}", asset.name)));
        }
        progress(format!("SHA-256 matches {}", sums.name));
    }
    let staging = builds::staging_dir(engines_dir, kind, &release.tag)?;
    let _ = std::fs::remove_dir_all(&staging);
    std::fs::create_dir_all(&staging)?;
    let result = place(&staging, &asset.name, &bytes, src.exe, os).and_then(|bin_dir| builds::finish_install(engines_dir, kind, &bin_dir, &release.tag));
    let _ = std::fs::remove_dir_all(&staging);
    let build = result?;
    progress(format!(
        "Installed {} {} at {} (earlier versions are kept; switch back on the Engines page)",
        kind.display_name(),
        release.tag,
        build.server
    ));
    Ok(release.tag)
}

/// Put the executable from a downloaded release file into a folder of its own inside `staging`
/// and return that folder.
fn place(staging: &Path, asset_name: &str, bytes: &[u8], exe: &str, os: Os) -> Result<PathBuf> {
    let out = staging.join("build");
    std::fs::create_dir_all(&out)?;
    let target = out.join(exe_name(exe, os));
    if asset_name.ends_with(".zip") || asset_name.ends_with(".tar.gz") {
        let unpacked = staging.join("unpacked");
        std::fs::create_dir_all(&unpacked)?;
        let archive = staging.join(asset_name);
        std::fs::write(&archive, bytes)?;
        install::extract_archive(&archive, &unpacked)?;
        let dir = install::find_binary_dir(&unpacked, exe).ok_or_else(|| Error::Other(format!("{exe} not found in {asset_name}")))?;
        let found = [exe_name(exe, os), exe.to_string()]
            .into_iter()
            .map(|n| dir.join(n))
            .find(|p| p.is_file())
            .ok_or_else(|| Error::Other(format!("{exe} not found in {asset_name}")))?;
        std::fs::rename(&found, &target)?;
    } else {
        std::fs::write(&target, bytes)?;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o755))?;
    }
    Ok(out)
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
}
