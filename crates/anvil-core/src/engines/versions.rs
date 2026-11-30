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
        // TabbyAPI publishes no releases; Msty is not on GitHub.
        EngineKind::LmStudio | EngineKind::OpenAiCompatible | EngineKind::TabbyApi | EngineKind::Msty => None,
    }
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
        EngineKind::Ollama => text.lines().find_map(|l| l.trim().strip_prefix("ollama version is ").map(|v| v.trim().to_string())),
        EngineKind::Strata => text.lines().find_map(|l| {
            let rest = l.trim().strip_prefix("strata ")?;
            first_version_token(rest)
        }),
        EngineKind::LmStudio => text.lines().find_map(|l| l.trim().strip_prefix("CLI commit:").map(|c| format!("CLI {}", c.trim()))),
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
        let strata = "strata 0.2.21.1 (build 0.1.68; python 3.12.15 at C:\\S\\python.exe)\n";
        assert_eq!(parse_version_output(EngineKind::Strata, strata).as_deref(), Some("0.2.21.1"));
        let lms = "   __   __\nlms is LM Studio's CLI utility\nCLI commit: 138dcff\n";
        assert_eq!(parse_version_output(EngineKind::LmStudio, lms).as_deref(), Some("CLI 138dcff"));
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
    fn release_feeds() {
        assert_eq!(release_repo(EngineKind::LlamaCpp), Some("ggml-org/llama.cpp"));
        assert_eq!(release_repo(EngineKind::LmStudio), None);
        assert_eq!(version_args(EngineKind::LmStudio), &["version"]);
    }
}
