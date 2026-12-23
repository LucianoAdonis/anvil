//! Installed versus latest engine versions.
//!
//! Installed versions come from each engine's own `--version` output (or the build Anvil keeps
//! active for llama.cpp); latest versions come from the engine's official GitHub releases.
//! LM Studio updates itself in its app and publishes no release feed Anvil can read, so its
//! latest version is reported as unknown.

use serde::{Deserialize, Serialize};

use super::EngineKind;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum UpdateState {
    UpToDate,
    UpdateAvailable,
    /// Installed is newer than the latest release (a nightly or a source build).
    Newer,
    NotInstalled,
    /// One of the two versions is unknown, or they cannot be compared.
    Unknown,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct UpdateCheck {
    pub kind: EngineKind,
    pub name: String,
    pub installed: Option<String>,
    pub latest: Option<String>,
    pub state: UpdateState,
    /// Where the latest version was read, or why it could not be.
    pub source: String,
    /// Release notes or download page.
    pub release_url: String,
    /// The user chose an older version while a newer one is on disk: not flagged as outdated.
    #[serde(default)]
    pub held: bool,
    /// The installed version is what a running server says it is (engines Anvil only connects to).
    #[serde(default)]
    pub running: bool,
}

/// GitHub repository whose latest release is the engine's latest version.
pub fn release_repo(kind: EngineKind) -> Option<&'static str> {
    match kind {
        EngineKind::LlamaCpp => Some("ggml-org/llama.cpp"),
        EngineKind::Ollama => Some("ollama/ollama"),
        EngineKind::Strata => Some("Niko1221/Strata"),
        EngineKind::KoboldCpp => Some("LostRuins/koboldcpp"),
        EngineKind::Llamafile => Some("mozilla-ai/llamafile"),
        EngineKind::LlamaSwap => Some("mostlygeek/llama-swap"),
        EngineKind::MlxLm => Some("ml-explore/mlx-lm"),
        EngineKind::Vllm => Some("vllm-project/vllm"),
        EngineKind::Sglang => Some("sgl-project/sglang"),
        EngineKind::Jan => Some("janhq/jan"),
        EngineKind::LocalAi => Some("mudler/LocalAI"),
        EngineKind::Lemonade => Some("lemonade-sdk/lemonade"),
        EngineKind::TextGen => Some("oobabooga/textgen"),
        EngineKind::Gpt4All => Some("nomic-ai/gpt4all"),
        EngineKind::Basalt => Some("jesdga95/basalt"),
        EngineKind::MistralRs => Some("EricLBuehler/mistral.rs"),
        EngineKind::DockerModelRunner => Some("docker/model-runner"),
        EngineKind::Magnitude => Some("magnitudedev/magnitude"),
        // TabbyAPI publishes no releases; Msty is not on GitHub.
        EngineKind::LmStudio | EngineKind::OpenAiCompatible | EngineKind::TabbyApi | EngineKind::Msty => None,
    }
}

/// Engines whose installed version Anvil reads (`--version`) and compares with their latest
/// GitHub release: the four first-class engines and the three Anvil installs from release
/// files. Engines that are apps (Jan, GPT4All) or Linux servers are left out. MLX-LM is read
/// with its own Python (`mlx::version_args`) and compared with PyPI, where pip, uv and pipx get it.
pub const UPDATE_KINDS: [EngineKind; 9] = [
    EngineKind::LlamaCpp,
    EngineKind::LmStudio,
    EngineKind::Ollama,
    EngineKind::Strata,
    EngineKind::KoboldCpp,
    EngineKind::Llamafile,
    EngineKind::LlamaSwap,
    EngineKind::LocalAi,
    EngineKind::MlxLm,
];

/// Engines Anvil only connects to, whose servers report the version that their release tags
/// name: checked while one answers. Strata is not here: its server reports the engine's version
/// (0.1.x), not Strata's (0.2.x).
pub fn checked_while_running(kind: EngineKind) -> bool {
    matches!(kind, EngineKind::Basalt | EngineKind::Magnitude | EngineKind::Vllm | EngineKind::Lemonade)
}

/// The version in a release tag, for engines whose tag is not the bare version: Magnitude tags
/// each package of its repository (`@magnitudedev/cli@0.3.48`), and only the CLI is the server.
pub fn tag_version(kind: EngineKind, tag: &str) -> Option<String> {
    if kind == EngineKind::Magnitude {
        return match tag.rsplit_once('@') {
            Some((package, v)) if package.ends_with("/cli") => Some(v.to_string()),
            Some((package, _)) if !package.is_empty() => None,
            _ => Some(tag.to_string()),
        };
    }
    Some(tag.to_string())
}

/// Arguments that print an engine's version without starting a server.
pub fn version_args(kind: EngineKind) -> &'static [&'static str] {
    match kind {
        EngineKind::LmStudio => &["version"],
        _ => &["--version"],
    }
}

/// Pull the version out of an engine's `--version` output.
/// - llama.cpp: `version: 0.6.0-dev (build 11541, commit f2918cabb)` or the older
///   `version: 6789 (abc1234)` -> `b11541` / `b6789` (the release tag form).
/// - Ollama: `ollama version is 0.12.3` -> `0.12.3` (warnings on other lines are skipped).
/// - Strata: `strata 0.2.21.1 (build 0.1.68; ...)` -> `0.2.21.1`.
/// - LM Studio's `lms version` prints only a CLI commit: `CLI commit: 138dcff` -> `CLI 138dcff`.
pub fn parse_version_output(kind: EngineKind, text: &str) -> Option<String> {
    match kind {
        EngineKind::LlamaCpp => {
            let line = text.lines().find(|l| l.trim_start().starts_with("version:"))?;
            if let Some(i) = line.find("build ") {
                let n: String = line[i + 6..].chars().take_while(char::is_ascii_digit).collect();
                if !n.is_empty() {
                    return Some(format!("b{n}"));
                }
            }
            let rest = line.trim_start().trim_start_matches("version:").trim();
            let n: String = rest.chars().take_while(char::is_ascii_digit).collect();
            (!n.is_empty() && !rest[n.len()..].starts_with('.')).then(|| format!("b{n}"))
        }
        // With no server running, Ollama 0.40 prints only `Warning: client version is 0.40.19`.
        EngineKind::Ollama => text
            .lines()
            .find_map(|l| l.trim().strip_prefix("ollama version is ").map(|v| v.trim().to_string()))
            .or_else(|| text.lines().find_map(|l| l.split("client version is ").nth(1).map(|v| v.trim().to_string()))),
        EngineKind::Strata => text.lines().find_map(|l| {
            let rest = l.trim().strip_prefix("strata ")?;
            first_version_token(rest)
        }),
        EngineKind::LmStudio => text.lines().find_map(|l| l.trim().strip_prefix("CLI commit:").map(|c| format!("CLI {}", c.trim()))),
        // Captured 2026-11-30 from the release builds Anvil installs:
        // KoboldCpp 1.125.1 prints `1.125.1`; llamafile 0.10.6 `llamafile v0.10.6`;
        // LocalAI 5.1.1 `v5.1.1`. Each is reported in the form of its release tag.
        EngineKind::KoboldCpp => text.lines().find_map(|l| first_version_token(l.trim())),
        EngineKind::Llamafile => text.lines().find_map(|l| first_version_token(l.trim().strip_prefix("llamafile")?)),
        EngineKind::LocalAi => text.lines().find_map(|l| first_version_token(l.trim()).map(|v| format!("v{v}"))),
        // llama-swap v278: `version: v278 (c86d913), built at 2026-11-30T01:31:56Z` -> `v278`.
        EngineKind::LlamaSwap => text.lines().find_map(|l| {
            let tok = l.trim().strip_prefix("version:")?.split_whitespace().next()?;
            let digits = tok.trim_start_matches('v');
            (!digits.is_empty() && digits.chars().all(|c| c.is_ascii_digit() || c == '.')).then(|| format!("v{digits}"))
        }),
        // `python -c "import mlx_lm; print(mlx_lm.__version__)"` -> `0.32.2`.
        EngineKind::MlxLm => super::mlx::parse_version(text),
        _ => None,
    }
}

fn first_version_token(s: &str) -> Option<String> {
    s.split(|c: char| c.is_whitespace() || c == '(' || c == ',' || c == ';')
        .map(|t| t.trim_start_matches('v'))
        .find(|t| t.starts_with(|c: char| c.is_ascii_digit()) && t.contains('.'))
        .map(str::to_string)
}

/// Numeric parts of a version for comparison: `b11541` -> [11541], `v0.12.3` -> [0, 12, 3],
/// `0.6.0-rc1` -> [0, 6, 0]; `b11541-abc` -> [11541]. `None` when it starts with no number.
pub fn version_key(v: &str) -> Option<Vec<u64>> {
    let t = v.trim().trim_start_matches(['v', 'V', 'b']);
    let core: String = t.chars().take_while(|c| c.is_ascii_digit() || *c == '.').collect();
    let parts: Vec<u64> = core.split('.').filter(|p| !p.is_empty()).map(|p| p.parse().ok()).collect::<Option<_>>()?;
    (!parts.is_empty()).then_some(parts)
}

/// Compare an installed version with the latest release.
pub fn compare(installed: Option<&str>, latest: Option<&str>, is_installed: bool) -> UpdateState {
    if !is_installed {
        return UpdateState::NotInstalled;
    }
    let (Some(i), Some(l)) = (installed, latest) else { return UpdateState::Unknown };
    match (version_key(i), version_key(l)) {
        (Some(a), Some(b)) => {
            let len = a.len().max(b.len());
            let pad = |v: &Vec<u64>| v.iter().copied().chain(std::iter::repeat(0)).take(len).collect::<Vec<_>>();
            match pad(&a).cmp(&pad(&b)) {
                std::cmp::Ordering::Less => UpdateState::UpdateAvailable,
                std::cmp::Ordering::Equal => UpdateState::UpToDate,
                std::cmp::Ordering::Greater => UpdateState::Newer,
            }
        }
        _ if i.trim_start_matches('v') == l.trim_start_matches('v') => UpdateState::UpToDate,
        _ => UpdateState::Unknown,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_version_outputs() {
        let llama_new = "ggml_cuda_init: found 1 CUDA devices\nversion: 0.6.0-dev (build 11541, commit f2918cabb)\nbuilt with Clang 20.1.8 for Windows x86_64\n";
        assert_eq!(parse_version_output(EngineKind::LlamaCpp, llama_new).as_deref(), Some("b11541"));
        assert_eq!(parse_version_output(EngineKind::LlamaCpp, "version: 6789 (abc1234)\n").as_deref(), Some("b6789"));
        assert_eq!(parse_version_output(EngineKind::LlamaCpp, "nothing"), None);
        let ollama = "Warning: could not connect to a running Ollama instance\nollama version is 0.12.3\n";
        assert_eq!(parse_version_output(EngineKind::Ollama, ollama).as_deref(), Some("0.12.3"));
        // Captured from Ollama 0.40.19 on 2026-11-30 with no server running.
        let ollama_alone = "Warning: could not connect to a running Ollama instance\nWarning: client version is 0.40.19\n";
        assert_eq!(parse_version_output(EngineKind::Ollama, ollama_alone).as_deref(), Some("0.40.19"));
        let strata = "strata 0.2.21.1 (build 0.1.68; python 3.12.15 at C:\\S\\python.exe)\n";
        assert_eq!(parse_version_output(EngineKind::Strata, strata).as_deref(), Some("0.2.21.1"));
        let lms = "   __   __\nlms is LM Studio's CLI utility\nCLI commit: 138dcff\n";
        assert_eq!(parse_version_output(EngineKind::LmStudio, lms).as_deref(), Some("CLI 138dcff"));
    }

    #[test]
    fn parses_the_release_file_engines_as_captured() {
        // stdout and stderr of `--version`, joined as `commands::run_version` joins them.
        let p = |k, t: &str| parse_version_output(k, &format!("{t}\n\n"));
        assert_eq!(p(EngineKind::KoboldCpp, "1.125.1").as_deref(), Some("1.125.1"));
        assert_eq!(p(EngineKind::Llamafile, "llamafile v0.10.6").as_deref(), Some("0.10.6"));
        assert_eq!(p(EngineKind::LlamaSwap, "version: v278 (c86d913), built at 2026-11-30T01:31:56Z").as_deref(), Some("v278"));
        assert_eq!(p(EngineKind::LocalAi, "v5.1.1").as_deref(), Some("v5.1.1"));
        assert_eq!(p(EngineKind::MlxLm, "0.32.2").as_deref(), Some("0.32.2"));
        assert_eq!(compare(p(EngineKind::MlxLm, "0.32.2").as_deref(), Some("v0.32.2"), true), UpdateState::UpToDate);
        // Each compares with its latest release tag.
        assert_eq!(compare(p(EngineKind::KoboldCpp, "1.125.1").as_deref(), Some("v1.125.1"), true), UpdateState::UpToDate);
        assert_eq!(compare(p(EngineKind::Llamafile, "llamafile v0.10.6").as_deref(), Some("0.10.6"), true), UpdateState::UpToDate);
        assert_eq!(compare(Some("v278"), Some("v279"), true), UpdateState::UpdateAvailable);
        assert_eq!(p(EngineKind::LlamaSwap, "version: local-build"), None);
        assert_eq!(p(EngineKind::KoboldCpp, "usage: koboldcpp"), None);
        for k in UPDATE_KINDS {
            assert!(k == EngineKind::LmStudio || release_repo(k).is_some(), "{k:?} has a release feed");
        }
    }

    #[test]
    fn version_keys() {
        assert_eq!(version_key("b11541"), Some(vec![11541]));
        assert_eq!(version_key("b11541-abc"), Some(vec![11541]));
        assert_eq!(version_key("v0.12.3"), Some(vec![0, 12, 3]));
        assert_eq!(version_key("0.6.0-rc1"), Some(vec![0, 6, 0]));
        assert_eq!(version_key("CLI 138dcff"), None);
        assert_eq!(version_key("llama-swap"), None);
    }

    #[test]
    fn compares() {
        assert_eq!(compare(Some("b11541"), Some("b11600"), true), UpdateState::UpdateAvailable);
        assert_eq!(compare(Some("b11600"), Some("b11600"), true), UpdateState::UpToDate);
        assert_eq!(compare(Some("0.12.3"), Some("v0.12.10"), true), UpdateState::UpdateAvailable, "numeric, not text");
        assert_eq!(compare(Some("0.12"), Some("v0.12.0"), true), UpdateState::UpToDate);
        assert_eq!(compare(Some("0.13.0"), Some("v0.12.10"), true), UpdateState::Newer);
        assert_eq!(compare(Some("CLI 138dcff"), None, true), UpdateState::Unknown);
        assert_eq!(compare(None, Some("b1"), true), UpdateState::Unknown);
        assert_eq!(compare(None, Some("b1"), false), UpdateState::NotInstalled);
    }

    #[test]
    fn versions_of_running_servers() {
        assert_eq!(tag_version(EngineKind::Magnitude, "@magnitudedev/cli@0.3.48").as_deref(), Some("0.3.48"));
        assert_eq!(tag_version(EngineKind::Magnitude, "@magnitudedev/desktop@9.0.0"), None, "another package's version");
        assert_eq!(tag_version(EngineKind::Basalt, "v0.10.0").as_deref(), Some("v0.10.0"));
        assert_eq!(compare(Some("0.9.0"), Some("v0.10.0"), true), UpdateState::UpdateAvailable);
        assert!(!checked_while_running(EngineKind::Strata));
        for k in EngineKind::ALL {
            assert!(!(checked_while_running(k) && UPDATE_KINDS.contains(&k)), "{k:?} is checked once");
        }
    }

    #[test]
    fn release_feeds() {
        assert_eq!(release_repo(EngineKind::LlamaCpp), Some("ggml-org/llama.cpp"));
        assert_eq!(release_repo(EngineKind::LmStudio), None);
        assert_eq!(version_args(EngineKind::LmStudio), &["version"]);
    }
}
