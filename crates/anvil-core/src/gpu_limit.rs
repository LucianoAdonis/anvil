//! The macOS GPU memory limit on Apple Silicon ("wired limit").
//!
//! The GPU on a Mac shares system RAM, but macOS only lets it wire part of it. That cap decides
//! which models fit. It can be raised until the next restart with
//! `sudo sysctl iogpu.wired_limit_mb=<MB>` (macOS 14 and later; `0` restores the default).
//!
//! Anvil reads the cap and suggests a value; it never runs `sudo` itself. The UI shows the
//! command for the user to paste into Terminal. Research and sources:
//! `docs/MACOS.md`, section "GPU memory limit".
//!
//! Where the number comes from, best first:
//! 1. `MTLDevice.recommendedMaxWorkingSetSize` (Metal): the real current cap in bytes, which
//!    already reflects a raised `iogpu.wired_limit_mb`.
//! 2. `sysctl -n iogpu.wired_limit_mb` when it is not 0 (0 means "the macOS default").
//! 3. An estimate from RAM (`estimated_default_mb`).

use serde::{Deserialize, Serialize};

const GIB_MB: u64 = 1024;

/// Where `GpuLimit::current_mb` came from.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum LimitSource {
    /// Metal's `recommendedMaxWorkingSetSize`.
    Metal,
    /// A non-zero `iogpu.wired_limit_mb`, set by the user.
    Sysctl,
    /// Neither could be read; estimated from RAM.
    Estimate,
}

/// The GPU memory limit of this Mac and what Anvil suggests doing about it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct GpuLimit {
    pub ram_mb: u64,
    /// The limit in effect now, in MB.
    pub current_mb: u64,
    pub source: LimitSource,
    /// `iogpu.wired_limit_mb` as read: `Some(0)` is the default, `Some(n)` a raised limit,
    /// `None` when the key does not exist (macOS 13 or older, or removed by an update).
    pub sysctl_mb: Option<u64>,
    /// Anvil's estimate of the macOS default for this much RAM.
    pub estimated_default_mb: u64,
    /// The highest limit Anvil suggests, or `None` when raising it is not advised (8 GB Macs).
    pub suggested_mb: Option<u64>,
    /// RAM left for macOS and other apps at `suggested_mb`.
    pub reserve_mb: Option<u64>,
    /// `sudo sysctl iogpu.wired_limit_mb=<suggested_mb>`, when there is a suggestion and the key exists.
    pub raise_command: Option<String>,
    pub reset_command: String,
    pub check_command: String,
}

/// The macOS default GPU limit for `ram_mb` of unified memory, as an estimate. Used only when
/// neither Metal nor sysctl answers.
///
/// Reported values: about two thirds on 8 and 16 GB Macs (llama.cpp logs show 10922 MB on
/// 16 GB), about three quarters above that (18186 MiB measured on a 24 GB M4, 48 GB on 64 GB).
/// Earlier versions of Anvil used two thirds up to 36 GB, which undercounts 24 to 36 GB Macs.
pub fn estimated_default_mb(ram_mb: u64) -> u64 {
    if ram_mb <= 16 * GIB_MB {
        ram_mb * 2 / 3
    } else {
        ram_mb * 3 / 4
    }
}

/// RAM to leave for macOS and other apps when raising the limit: a quarter of RAM below 32 GB,
/// otherwise the larger of 8 GB and a fifth of RAM. `None` for 8 GB Macs and smaller, where
/// raising it is not advised at all.
pub fn suggested_reserve_mb(ram_mb: u64) -> Option<u64> {
    if ram_mb <= 8 * GIB_MB + 512 {
        return None;
    }
    if ram_mb < 32 * GIB_MB {
        return Some(ram_mb / 4);
    }
    Some((8 * GIB_MB).max(ram_mb / 5))
}

/// The highest limit Anvil suggests: RAM minus the reserve, rounded down to a whole GB. `None`
/// when raising is not advised or would not give the GPU at least 1 GB more than `current_mb`.
pub fn suggested_limit_mb(ram_mb: u64, current_mb: u64) -> Option<u64> {
    let reserve = suggested_reserve_mb(ram_mb)?;
    let limit = ram_mb.saturating_sub(reserve) / GIB_MB * GIB_MB;
    (limit >= current_mb + GIB_MB).then_some(limit)
}

pub fn raise_command(mb: u64) -> String {
    format!("sudo sysctl iogpu.wired_limit_mb={mb}")
}

pub const RESET_COMMAND: &str = "sudo sysctl iogpu.wired_limit_mb=0";
pub const CHECK_COMMAND: &str = "sysctl iogpu.wired_limit_mb";

/// Build the view from what was read. `metal_bytes` is `recommendedMaxWorkingSetSize`;
/// `sysctl_mb` is `iogpu.wired_limit_mb` (`None` when the key is missing).
pub fn assess(ram_mb: u64, metal_bytes: Option<u64>, sysctl_mb: Option<u64>) -> GpuLimit {
    let estimated_default_mb = estimated_default_mb(ram_mb);
    let (current_mb, source) = match (metal_bytes.filter(|b| *b > 0), sysctl_mb.filter(|m| *m > 0)) {
        (Some(b), _) => ((b / (1 << 20)).min(ram_mb), LimitSource::Metal),
        (None, Some(m)) => (m.min(ram_mb), LimitSource::Sysctl),
        (None, None) => (estimated_default_mb, LimitSource::Estimate),
    };
    let suggested_mb = suggested_limit_mb(ram_mb, current_mb);
    let reserve_mb = suggested_mb.map(|s| ram_mb - s);
    GpuLimit {
        ram_mb,
        current_mb,
        source,
        sysctl_mb,
        estimated_default_mb,
        suggested_mb,
        reserve_mb,
        raise_command: suggested_mb.filter(|_| sysctl_mb.is_some()).map(raise_command),
        reset_command: RESET_COMMAND.into(),
        check_command: CHECK_COMMAND.into(),
    }
}

/// Parse `sysctl -n iogpu.wired_limit_mb` output.
pub fn parse_sysctl_mb(out: &str) -> Option<u64> {
    out.trim().parse().ok()
}

/// Read this Mac's limit. `None` on other systems.
pub fn detect(ram_bytes: u64) -> Option<GpuLimit> {
    #[cfg(target_os = "macos")]
    {
        let sysctl = std::process::Command::new("/usr/sbin/sysctl")
            .args(["-n", "iogpu.wired_limit_mb"])
            .output()
            .ok()
            .filter(|o| o.status.success())
            .and_then(|o| parse_sysctl_mb(&String::from_utf8_lossy(&o.stdout)));
        Some(assess(ram_bytes / (1 << 20), metal::recommended_max_working_set(), sysctl))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = ram_bytes;
        None
    }
}

/// `detect` with this machine's RAM.
pub fn detect_here() -> Option<GpuLimit> {
    let mut sys = sysinfo::System::new().ok()?;
    sys.refresh_memory();
    detect(sys.total_memory())
}

/// The GPU budget macOS gives the GPU right now, in MB (Metal, then sysctl, then the estimate).
pub fn current_budget_mb(ram_mb: u64) -> u64 {
    detect(ram_mb * (1 << 20)).map(|l| l.current_mb).unwrap_or_else(|| estimated_default_mb(ram_mb))
}

/// `MTLCreateSystemDefaultDevice().recommendedMaxWorkingSetSize`, looked up at run time with
/// `dlopen`/`dlsym` so nothing extra is linked and a missing framework just gives `None`.
#[cfg(target_os = "macos")]
mod metal {
    use std::ffi::{c_char, c_int, c_void, CStr};

    unsafe extern "C" {
        fn dlopen(path: *const c_char, mode: c_int) -> *mut c_void;
        fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
    }
    const RTLD_LAZY: c_int = 0x1;

    type CreateDevice = unsafe extern "C" fn() -> *mut c_void;
    type SelRegister = unsafe extern "C" fn(*const c_char) -> *mut c_void;
    type MsgSendU64 = unsafe extern "C" fn(*mut c_void, *mut c_void) -> u64;
    type MsgSendVoid = unsafe extern "C" fn(*mut c_void, *mut c_void);

    unsafe fn sym(handle: *mut c_void, name: &CStr) -> Option<*mut c_void> {
        // SAFETY: the caller supplies a live dlopen handle and CStr is NUL-terminated.
        let p = unsafe { dlsym(handle, name.as_ptr()) };
        (!p.is_null()).then_some(p)
    }

    pub fn recommended_max_working_set() -> Option<u64> {
        unsafe {
            let metal = dlopen(c"/System/Library/Frameworks/Metal.framework/Metal".as_ptr(), RTLD_LAZY);
            let objc = dlopen(c"/usr/lib/libobjc.A.dylib".as_ptr(), RTLD_LAZY);
            if metal.is_null() || objc.is_null() {
                return None;
            }
            let create: CreateDevice = std::mem::transmute(sym(metal, c"MTLCreateSystemDefaultDevice")?);
            let sel_register: SelRegister = std::mem::transmute(sym(objc, c"sel_registerName")?);
            let msg_send = sym(objc, c"objc_msgSend")?;
            let device = create();
            if device.is_null() {
                return None;
            }
            let get: MsgSendU64 = std::mem::transmute(msg_send);
            let bytes = get(device, sel_register(c"recommendedMaxWorkingSetSize".as_ptr()));
            let release: MsgSendVoid = std::mem::transmute(msg_send);
            release(device, sel_register(c"release".as_ptr()));
            (bytes > 0).then_some(bytes)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const GB: u64 = 1024;

    #[test]
    fn default_estimate_is_two_thirds_up_to_16_gb_then_three_quarters() {
        assert_eq!(estimated_default_mb(8 * GB), 8 * GB * 2 / 3);
        assert_eq!(estimated_default_mb(16 * GB), 10922);
        assert_eq!(estimated_default_mb(24 * GB), 18 * GB, "a 24 GB M4 reports about 74%");
        assert_eq!(estimated_default_mb(36 * GB), 27 * GB);
        assert_eq!(estimated_default_mb(64 * GB), 48 * GB);
        assert_eq!(estimated_default_mb(128 * GB), 96 * GB);
    }

    #[test]
    fn reserve_leaves_a_quarter_below_32_gb_then_8_gb_or_a_fifth() {
        assert_eq!(suggested_reserve_mb(8 * GB), None, "8 GB Macs: do not raise");
        assert_eq!(suggested_reserve_mb(16 * GB), Some(4 * GB));
        assert_eq!(suggested_reserve_mb(24 * GB), Some(6 * GB));
        assert_eq!(suggested_reserve_mb(32 * GB), Some(8 * GB));
        assert_eq!(suggested_reserve_mb(36 * GB), Some(8 * GB));
        assert_eq!(suggested_reserve_mb(64 * GB), Some(64 * GB / 5));
        assert_eq!(suggested_reserve_mb(128 * GB), Some(128 * GB / 5));
    }

    #[test]
    fn suggestion_is_whole_gb_and_only_when_it_helps() {
        // 64 GB: reserve 12.8 GB -> 51.2 GB -> 51 GB.
        assert_eq!(suggested_limit_mb(64 * GB, 48 * GB), Some(51 * GB));
        // 32 GB with a two-thirds default (21 GB): 24 GB.
        assert_eq!(suggested_limit_mb(32 * GB, 21 * GB), Some(24 * GB));
        // Already raised to the suggestion or beyond: nothing to suggest.
        assert_eq!(suggested_limit_mb(64 * GB, 51 * GB), None);
        assert_eq!(suggested_limit_mb(64 * GB, 60 * GB), None);
        // 16 GB at the default: 12 GB is 1 GB more than 10.7 GB, so it is offered.
        assert_eq!(suggested_limit_mb(16 * GB, 10922), Some(12 * GB));
        assert_eq!(suggested_limit_mb(8 * GB, 5461), None);
    }

    #[test]
    fn metal_wins_over_sysctl_and_the_estimate() {
        let l = assess(64 * GB, Some(48 * GB * (1 << 20)), Some(0));
        assert_eq!(l.source, LimitSource::Metal);
        assert_eq!(l.current_mb, 48 * GB);
        assert_eq!(l.suggested_mb, Some(51 * GB));
        assert_eq!(l.reserve_mb, Some(13 * GB));
        assert_eq!(l.raise_command.as_deref(), Some("sudo sysctl iogpu.wired_limit_mb=52224"));
        assert_eq!(l.reset_command, "sudo sysctl iogpu.wired_limit_mb=0");
    }

    #[test]
    fn a_raised_sysctl_value_is_used_when_metal_is_unavailable() {
        let l = assess(64 * GB, None, Some(56 * GB));
        assert_eq!(l.source, LimitSource::Sysctl);
        assert_eq!(l.current_mb, 56 * GB);
        assert_eq!(l.suggested_mb, None, "already above Anvil's suggestion");
    }

    #[test]
    fn falls_back_to_the_estimate_and_hides_the_command_without_the_key() {
        let l = assess(24 * GB, None, None);
        assert_eq!(l.source, LimitSource::Estimate);
        assert_eq!(l.current_mb, 18 * GB);
        assert_eq!(l.suggested_mb, None, "18 GB is already the 6 GB-reserve suggestion");
        // 32 GB: the 8 GB reserve leaves 24 GB, the same as the default, so nothing to gain.
        assert_eq!(assess(32 * GB, None, None).suggested_mb, None);
        let l = assess(48 * GB, None, None);
        assert_eq!(l.suggested_mb, Some(38 * GB));
        assert_eq!(l.raise_command, None, "macOS without iogpu.wired_limit_mb: no command");
    }

    #[test]
    fn values_above_ram_are_clamped() {
        assert_eq!(assess(16 * GB, None, Some(99 * GB)).current_mb, 16 * GB);
    }

    #[test]
    fn parses_sysctl_output() {
        assert_eq!(parse_sysctl_mb("0\n"), Some(0));
        assert_eq!(parse_sysctl_mb(" 57344 "), Some(57344));
        assert_eq!(parse_sysctl_mb("sysctl: unknown oid"), None);
    }
}
