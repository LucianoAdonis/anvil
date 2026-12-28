//! Hugging Face: search GGUF repos, list their files, download with resume and SHA-256 check.

use std::path::Path;

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;

use crate::{Error, Result};

pub const HF: &str = "https://huggingface.co";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct HfModel {
    /// `publisher/repo`
    pub id: String,
    pub downloads: u64,
    pub likes: u64,
    pub last_modified: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct HfFile {
    /// Path inside the repo, e.g. `Q4_K_M/model-Q4_K_M-00001-of-00002.gguf`.
    pub path: String,
    pub size: u64,
    /// LFS SHA-256 when the file is stored in LFS.
    pub sha256: Option<String>,
    /// From `gguf_quant(path)`.
    pub quant: Option<String>,
}

/// Parse `GET /api/models?search=...&filter=gguf`: a JSON array of objects with `id` (or
/// `modelId`), `downloads`, `likes`, `lastModified`. Missing numbers are 0. Entries without an id
/// are skipped. A body that is not a JSON array is `Err(Error::Parse)`.
pub fn parse_search(body: &str) -> Result<Vec<HfModel>> {
    let arr: serde_json::Value = serde_json::from_str(body).map_err(|e| Error::Parse(e.to_string()))?;
    if !arr.is_array() {
        return Err(Error::Parse("expected JSON array".into()));
    }
    let mut models = Vec::new();
    for item in arr.as_array().unwrap() {
        let id = match (item.get("id"), item.get("modelId")) {
            (Some(v), _) | (_, Some(v)) => v.as_str().ok_or_else(|| Error::Parse("id/modelId not a string".into()))?,
            _ => continue, // skip entries without an id
        };
        let downloads = item["downloads"].as_u64().unwrap_or(0);
        let likes = item["likes"].as_u64().unwrap_or(0);
        let last_modified = item["lastModified"].as_str().map(String::from);
        models.push(HfModel {
            id: id.to_string(),
            downloads,
            likes,
            last_modified,
        });
    }
    Ok(models)
}

/// Parse `GET /api/models/<repo>/tree/main?recursive=true`: a JSON array of
/// `{"type":"file"|"directory","path","size","lfs":{"oid","size"}}`. Keep only `type == "file"`
/// entries whose path ends with `.gguf` (case-insensitive). `size` is `lfs.size` when present,
/// else `size`. `sha256` is `lfs.oid` (strip a leading `sha256:` if present). Sorted by path.
pub fn parse_tree(body: &str) -> Result<Vec<HfFile>> {
    Ok(parse_tree_all(body)?.into_iter().filter(|f| f.path.to_lowercase().ends_with(".gguf")).collect())
}

/// Every file of a `tree/main?recursive=true` listing (not only GGUF), parsed like
/// [`parse_tree`]: what an MLX model needs is the whole repo (config, tokenizer, shards).
pub fn parse_tree_all(body: &str) -> Result<Vec<HfFile>> {
    let arr: serde_json::Value = serde_json::from_str(body).map_err(|e| Error::Parse(e.to_string()))?;
    if !arr.is_array() {
        return Err(Error::Parse("expected JSON array".into()));
    }
    let mut files = Vec::new();
    for item in arr.as_array().unwrap() {
        let t = item["type"].as_str().ok_or_else(|| Error::Parse("missing type".into()))?;
        if t != "file" {
            continue;
        }
        let path = item["path"].as_str().ok_or_else(|| Error::Parse("missing path".into()))?.to_string();
        let size = match &item["lfs"]["size"] {
            serde_json::Value::Number(n) => n.as_u64().unwrap_or(0),
            _ => item["size"].as_u64().unwrap_or(0),
        };
        let sha256 = match &item["lfs"]["oid"] {
            serde_json::Value::String(s) => {
                let s = s.as_str();
                if let Some(stripped) = s.strip_prefix("sha256:") {
                    Some(stripped.to_string())
                } else {
                    Some(s.to_string())
                }
            }
            _ => None,
        };
        files.push(HfFile { path, size, sha256, quant: None });
    }
    files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(files)
}

/// The quantization label in a GGUF file name, upper-cased, or `None`.
/// Look at the file name only (after the last `/`), drop `.gguf` and a trailing shard suffix like
/// `-00001-of-00003`, then find the last match of one of these, case-insensitive, bounded by `-`,
/// `_`, `.` or the ends of the name:
/// `UD-` followed by one of the labels below (keep the `UD-` prefix),
/// `IQ1_S IQ1_M IQ2_XXS IQ2_XS IQ2_S IQ2_M IQ3_XXS IQ3_XS IQ3_S IQ3_M IQ4_XS IQ4_NL`,
/// `Q2_K Q2_K_L Q2_K_XL Q3_K_S Q3_K_M Q3_K_L Q3_K_XL Q4_0 Q4_1 Q4_K_S Q4_K_M Q4_K_L Q4_K_XL Q5_0 Q5_1
/// Q5_K_S Q5_K_M Q5_K_L Q5_K_XL Q6_K Q6_K_L Q6_K_XL Q8_0 Q8_K_XL MXFP4 BF16 F16 F32 TQ1_0 TQ2_0`.
/// Prefer the longest label at a position (Q4_K_XL over Q4_K).
pub fn gguf_quant(path: &str) -> Option<String> {
    // Extract filename after last '/'
    let name = path.rsplit('/').next().unwrap_or(path);

    // Drop .gguf suffix (case-insensitive)
    let stem_lower = name.to_lowercase();
    let stem = if let Some(s) = stem_lower.strip_suffix(".gguf") {
        s.to_string()
    } else {
        return None;
    };

    // Drop trailing shard suffix like -00001-of-00003 or just -NNNNN
    let mut cleaned = stem.clone();
    loop {
        if let Some(pos) = cleaned.rfind('-') {
            let after_dash = &cleaned[pos + 1..];
            // Shard is either all digits, or NNNNN-of-NNNNM pattern
            let is_shard = after_dash.chars().all(|c| c.is_ascii_digit()) ||
                (after_dash.contains("-of-") && {
                    let parts: Vec<&str> = after_dash.split('-').collect();
                    parts.len() == 3 &&
                        parts[0].chars().all(|c| c.is_ascii_digit()) &&
                        parts[1] == "of" &&
                        parts[2].chars().all(|c| c.is_ascii_digit())
                });
            if is_shard {
                cleaned.truncate(pos);
            } else {
                break;
            }
        } else {
            break;
        }
    }

    // Split into tokens on '-', '_', '.'
    let mut tokens: Vec<String> = Vec::new();
    let mut start = 0;
    for (i, c) in cleaned.char_indices() {
        if c == '-' || c == '_' || c == '.' {
            if start < i {
                tokens.push(cleaned[start..i].to_string());
            }
            start = i + 1;
        }
    }
    if start < cleaned.len() {
        tokens.push(cleaned[start..].to_string());
    }

    // Labels: UD-prefixed first, then base labels
    let base_labels = [
        "IQ1_S", "IQ1_M", "IQ2_XXS", "IQ2_XS", "IQ2_S", "IQ2_M",
        "IQ3_XXS", "IQ3_XS", "IQ3_S", "IQ3_M", "IQ4_XS", "IQ4_NL",
        "Q2_K", "Q2_K_L", "Q2_K_XL", "Q3_K_S", "Q3_K_M", "Q3_K_L", "Q3_K_XL",
        "Q4_0", "Q4_1", "Q4_K_S", "Q4_K_M", "Q4_K_L", "Q4_K_XL",
        "Q5_0", "Q5_1", "Q5_K_S", "Q5_K_M", "Q5_K_L", "Q5_K_XL",
        "Q6_K", "Q6_K_L", "Q6_K_XL", "Q8_0", "Q8_K_XL",
        "MXFP4", "BF16", "F16", "F32", "TQ1_0", "TQ2_0",
    ];
    // Unsloth's dynamic quants: `UD-` before any label (UD-Q2_K_XL, UD-IQ1_M, ...).
    let ud_labels: Vec<String> = base_labels.iter().map(|l| format!("UD-{l}")).collect();

    // For each label, compute its token representation (split on '-', '_', '.')
    let mut all_labels: Vec<(String, Vec<String>)> = Vec::new();
    for ud_label in &ud_labels {
        let toks = split_on_delimiters(ud_label);
        all_labels.push((ud_label.to_string(), toks));
    }
    for base_label in &base_labels {
        let toks = split_on_delimiters(base_label);
        all_labels.push((base_label.to_string(), toks));
    }

    // Find all matches: (end_token_index, label_name)
    // end_token_index is the last token index consumed by this match.
    let mut matches: Vec<(usize, String)> = Vec::new();

    for start_pos in 0..tokens.len() {
        for (label_name, label_toks) in &all_labels {
            if can_match_at(&tokens, start_pos, label_toks) {
                // end position is start_pos + label_toks.len() - 1
                let end_pos = start_pos + label_toks.len() - 1;
                matches.push((end_pos, label_name.to_string()));
            }
        }
    }

    if matches.is_empty() {
        return None;
    }

    // The last match wins (the one ending furthest right), then the longest label there.
    matches.sort_by(|a, b| b.0.cmp(&a.0).then(b.1.len().cmp(&a.1.len())));

    Some(matches.first().unwrap().1.to_uppercase())
}

fn split_on_delimiters(s: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut start = 0;
    for (i, c) in s.char_indices() {
        if c == '-' || c == '_' || c == '.' {
            if start < i {
                tokens.push(s[start..i].to_string());
            }
            start = i + 1;
        }
    }
    if start < s.len() {
        tokens.push(s[start..].to_string());
    }
    tokens
}

fn can_match_at(tokens: &[String], start_pos: usize, label_toks: &[String]) -> bool {
    if start_pos + label_toks.len() > tokens.len() {
        return false;
    }

    // Check each token matches (case-insensitive exact match)
    for (i, lt) in label_toks.iter().enumerate() {
        if tokens[start_pos + i].to_lowercase() != lt.to_lowercase() {
            return false;
        }
    }

    // Boundary check: the last matched token must be an exact match (not a prefix of a longer token)
    let end_idx = start_pos + label_toks.len();
    if end_idx < tokens.len() {
        let last_token = &tokens[end_idx - 1];
        let last_label_tok = label_toks.last().unwrap();

        if !last_token.to_lowercase().starts_with(&last_label_tok.to_lowercase()) {
            return false;
        }
    }

    true
}

/// What Hugging Face says about a model repo, shown next to files in the library.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct HfModelInfo {
    pub id: String,
    pub license: Option<String>,
    pub downloads: u64,
    pub likes: u64,
    pub pipeline_tag: Option<String>,
    pub base_model: Option<String>,
    pub gated: bool,
    pub last_modified: Option<String>,
    pub tags: Vec<String>,
}

/// Parse `GET /api/models/<repo>`. License comes from `cardData.license` or a `license:<x>` tag;
/// base model from `cardData.base_model` (string, or the first of a list); `gated` is true for
/// any value other than `false`.
pub fn parse_model_info(body: &str) -> Result<HfModelInfo> {
    let v: serde_json::Value = serde_json::from_str(body)?;
    let id = v["id"].as_str().or_else(|| v["modelId"].as_str()).ok_or_else(|| Error::Parse("no model id".into()))?.to_string();
    let tags: Vec<String> = v["tags"].as_array().map(|a| a.iter().filter_map(|t| t.as_str().map(str::to_string)).collect()).unwrap_or_default();
    let card = &v["cardData"];
    let license = card["license"]
        .as_str()
        .map(str::to_string)
        .or_else(|| tags.iter().find_map(|t| t.strip_prefix("license:").map(str::to_string)));
    let base_model = card["base_model"].as_str().map(str::to_string).or_else(|| card["base_model"][0].as_str().map(str::to_string));
    Ok(HfModelInfo {
        id,
        license,
        downloads: v["downloads"].as_u64().unwrap_or(0),
        likes: v["likes"].as_u64().unwrap_or(0),
        pipeline_tag: v["pipeline_tag"].as_str().map(str::to_string),
        base_model,
        gated: !matches!(v["gated"], serde_json::Value::Bool(false) | serde_json::Value::Null),
        last_modified: v["lastModified"].as_str().map(str::to_string),
        tags: tags.into_iter().filter(|t| !t.starts_with("license:") && !t.starts_with("region:")).take(12).collect(),
    })
}

pub async fn model_info(repo: &str, token: Option<&str>) -> Result<HfModelInfo> {
    let resp = client(token)?.get(format!("{HF}/api/models/{repo}")).send().await?;
    if !resp.status().is_success() {
        return Err(Error::Http(format!("{repo}: Hugging Face returned {}", resp.status())));
    }
    parse_model_info(&resp.text().await?)
}

/// The headers that sign a request in. reqwest drops them when Hugging Face redirects to its file
/// servers, so the token only ever reaches huggingface.co.
pub(crate) fn auth_headers(token: Option<&str>) -> Result<reqwest::header::HeaderMap> {
    let mut headers = reqwest::header::HeaderMap::new();
    if let Some(t) = token {
        // The error must not quote the token.
        let mut v = reqwest::header::HeaderValue::from_str(&format!("Bearer {t}")).map_err(|_| Error::Invalid("the Hugging Face token has characters a token cannot have".into()))?;
        v.set_sensitive(true);
        headers.insert(reqwest::header::AUTHORIZATION, v);
    }
    Ok(headers)
}

fn client(token: Option<&str>) -> Result<reqwest::Client> {
    Ok(reqwest::Client::builder().user_agent("anvil-app").default_headers(auth_headers(token)?).build()?)
}

/// A pasted access token, trimmed, or why it cannot be one.
pub fn clean_token(text: &str) -> Result<&str> {
    let t = text.trim();
    if t.starts_with("hf_") && t.len() > 10 && t.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
        Ok(t)
    } else {
        Err(Error::Invalid("that is not a Hugging Face access token: they start with hf_".into()))
    }
}

/// Ask Hugging Face whether it accepts a token, before it is stored.
pub async fn check_token(token: &str) -> Result<()> {
    let status = client(Some(token))?.get(format!("{HF}/api/whoami-v2")).send().await?.status();
    match status.as_u16() {
        200..=299 => Ok(()),
        401 | 403 => Err(Error::Invalid("Hugging Face does not accept this token. Check that it was copied whole and has not expired or been revoked.".into())),
        _ => Err(Error::Http(format!("could not check the token: Hugging Face returned {status}"))),
    }
}

pub async fn search(query: &str, limit: u32, token: Option<&str>) -> Result<Vec<HfModel>> {
    let url = format!("{HF}/api/models");
    let resp = client(token)?
        .get(&url)
        .query(&[("search", query), ("filter", "gguf"), ("sort", "downloads"), ("limit", &limit.to_string())])
        .send()
        .await?;
    if !resp.status().is_success() {
        return Err(Error::Http(format!("Hugging Face search returned {}", resp.status())));
    }
    parse_search(&resp.text().await?)
}

pub async fn list_files(repo: &str, token: Option<&str>) -> Result<Vec<HfFile>> {
    let url = format!("{HF}/api/models/{repo}/tree/main?recursive=true");
    let resp = client(token)?.get(&url).send().await?;
    if !resp.status().is_success() {
        return Err(Error::Http(format!("{repo}: Hugging Face returned {}", resp.status())));
    }
    let mut files = parse_tree(&resp.text().await?)?;
    for f in files.iter_mut() {
        f.quant = gguf_quant(&f.path);
    }
    Ok(files)
}

/// Every file in a repo's main branch (MLX models are whole repos).
pub async fn list_all_files(repo: &str, token: Option<&str>) -> Result<Vec<HfFile>> {
    let url = format!("{HF}/api/models/{repo}/tree/main?recursive=true");
    let resp = client(token)?.get(&url).send().await?;
    if !resp.status().is_success() {
        return Err(Error::Http(format!("{repo}: Hugging Face returned {}", resp.status())));
    }
    parse_tree_all(&resp.text().await?)
}

/// A small text file from a repo's main branch (an MLX repo's `config.json`).
pub async fn fetch_text(repo: &str, path: &str, token: Option<&str>) -> Result<String> {
    let url = resolve_url(repo, path);
    let resp = client(token)?.get(&url).send().await?;
    if !resp.status().is_success() {
        return Err(Error::Http(format!("{url} returned {}", resp.status())));
    }
    Ok(resp.text().await?)
}

/// Download URL of a file in a repo's main branch.
pub fn resolve_url(repo: &str, path: &str) -> String {
    resolve_url_at(repo, None, path)
}

/// Download URL of a file at a commit (`None`: the main branch). A download pinned to the commit
/// it started from cannot mix two uploads of the same file when it resumes.
pub fn resolve_url_at(repo: &str, revision: Option<&str>, path: &str) -> String {
    format!("{HF}/{repo}/resolve/{}/{path}", revision.unwrap_or("main"))
}

/// The commit id in `GET /api/models/<repo>/revision/main` (`"sha"`).
pub fn parse_revision_sha(body: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(body).ok()?;
    v["sha"].as_str().filter(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_hexdigit())).map(str::to_string)
}

/// The full length in a `Content-Range` header: `bytes 0-99/1000` and `bytes */1000` give 1000;
/// an unknown length (`/*`) or anything else gives `None`.
pub fn content_range_total(header: &str) -> Option<u64> {
    let (unit, rest) = header.trim().split_once(' ')?;
    if !unit.eq_ignore_ascii_case("bytes") {
        return None;
    }
    rest.rsplit_once('/')?.1.trim().parse().ok()
}

/// How every message about a refused request starts (`downloads::is_retryable` looks for it).
pub(crate) const REFUSED: &str = "Hugging Face refused";

/// The error for a refused Hugging Face request. 401 and 403 usually mean a gated repo, so the
/// message says what to do instead of only the status. `signed_in`: the request carried a token.
pub fn http_error(url: &str, status: reqwest::StatusCode, signed_in: bool) -> Error {
    let todo = match (status.as_u16(), signed_in) {
        (401 | 403, false) => "the repo is probably gated. Accept its license on huggingface.co, sign in to Hugging Face in Settings, Downloads, then retry.",
        (401, true) => "it no longer accepts your token. Sign in again in Settings, Downloads, then retry.",
        (403, true) => "your account has no access to this repo. Accept its license on huggingface.co (some owners approve each request), check that your token may read gated repos, then retry.",
        _ => return Error::Http(format!("{url} returned {status}")),
    };
    Error::Http(format!("{REFUSED} {url} ({status}): {todo}"))
}

/// The commit `main` points at now, and the listing entry of `path` at that commit (its LFS
/// SHA-256 and size), from the revision and tree APIs. The entry is `None` when the path is not
/// listed.
pub async fn file_at_main(repo: &str, path: &str, token: Option<&str>) -> Result<(String, Option<HfFile>)> {
    let c = client(token)?;
    let url = format!("{HF}/api/models/{repo}/revision/main");
    let resp = c.get(&url).send().await?;
    if !resp.status().is_success() {
        return Err(http_error(&url, resp.status(), token.is_some()));
    }
    let sha = parse_revision_sha(&resp.text().await?).ok_or_else(|| Error::Parse(format!("{repo}: no commit id in the revision")))?;
    let dir = path.rsplit_once('/').map(|(d, _)| d).unwrap_or("");
    let url = if dir.is_empty() { format!("{HF}/api/models/{repo}/tree/{sha}") } else { format!("{HF}/api/models/{repo}/tree/{sha}/{dir}") };
    let resp = c.get(&url).send().await?;
    if !resp.status().is_success() {
        return Err(http_error(&url, resp.status(), token.is_some()));
    }
    let file = parse_tree_all(&resp.text().await?)?.into_iter().find(|f| f.path == path);
    Ok((sha, file))
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct DownloadProgress {
    pub downloaded: u64,
    pub total: u64,
}

/// Download `repo/path` (at `revision`, else main) to `dest`, resuming from `dest.part`.
/// Verifies SHA-256 when `sha256` is given (a resumed download re-hashes the part already on disk
/// first). Calls `progress` at most every 4 MiB. `cancel` is checked between chunks.
///
/// A 416 answer to a resume is accepted only when its `Content-Range: bytes */N` says the file is
/// exactly as long as the part already on disk; otherwise the part is deleted and the download
/// starts over (its body, an error page, is never written into the file).
#[allow(clippy::too_many_arguments)]
pub async fn download(
    repo: &str,
    path: &str,
    revision: Option<&str>,
    dest: &Path,
    sha256: Option<&str>,
    token: Option<&str>,
    throttle: Option<&crate::downloads::Throttle>,
    cancel: &std::sync::atomic::AtomicBool,
    mut progress: impl FnMut(DownloadProgress),
) -> Result<()> {
    let url = resolve_url_at(repo, revision, path);
    // The queue's own name for it, so a cancel finds and deletes it.
    let part = crate::downloads::part_path(dest);
    if let Some(parent) = dest.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }
    for attempt in 0..2 {
        match download_once(&url, path, &part, sha256, token, throttle, cancel, &mut progress).await? {
            Some(()) => {
                tokio::fs::rename(&part, dest).await?;
                return Ok(());
            }
            None if attempt == 0 => {
                tokio::fs::remove_file(&part).await.ok();
            }
            None => break,
        }
    }
    Err(Error::Http(format!("{url}: the server refused the resume twice; try again later")))
}

/// One attempt of `download`: `Ok(None)` when the part on disk does not match the file (a 416
/// for another length) and must be deleted before trying again.
#[allow(clippy::too_many_arguments)]
async fn download_once(
    url: &str,
    path: &str,
    part: &Path,
    sha256: Option<&str>,
    token: Option<&str>,
    throttle: Option<&crate::downloads::Throttle>,
    cancel: &std::sync::atomic::AtomicBool,
    progress: &mut impl FnMut(DownloadProgress),
) -> Result<Option<()>> {
    use std::sync::atomic::Ordering;
    let url = url.to_string();
    let part = part.to_path_buf();
    let mut hasher = Sha256::new();
    let mut have = 0u64;
    if part.exists() {
        let mut f = tokio::fs::File::open(&part).await?;
        let mut buf = vec![0u8; 8 << 20];
        loop {
            use tokio::io::AsyncReadExt;
            let n = f.read(&mut buf).await?;
            if n == 0 {
                break;
            }
            hasher.update(&buf[..n]);
            have += n as u64;
        }
    }
    let mut req = crate::downloads::client_with(auth_headers(token)?)?.get(&url);
    if have > 0 {
        req = req.header(reqwest::header::RANGE, format!("bytes={have}-"));
    }
    let resp = req.send().await?;
    let status = resp.status();
    if status.as_u16() == 416 {
        // Complete only when the server says the file is exactly what we have.
        let full = resp.headers().get(reqwest::header::CONTENT_RANGE).and_then(|v| v.to_str().ok()).and_then(content_range_total);
        if have == 0 || full != Some(have) {
            return Ok(None);
        }
        progress(DownloadProgress { downloaded: have, total: have });
        if let Some(expected) = sha256 {
            let got = crate::library::shared::hex(&hasher.finalize());
            if !got.eq_ignore_ascii_case(expected) {
                return Ok(None);
            }
        }
        return Ok(Some(()));
    } else if !status.is_success() {
        return Err(http_error(&url, status, token.is_some()));
    }
    if have > 0 && status.as_u16() == 200 {
        // Server ignored the range: start over.
        have = 0;
        hasher = Sha256::new();
        tokio::fs::remove_file(&part).await.ok();
    }
    let total = resp
        .headers()
        .get(reqwest::header::CONTENT_RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(content_range_total)
        .or_else(|| resp.content_length().map(|l| l + have))
        .unwrap_or(0);
    let mut file = tokio::fs::OpenOptions::new().create(true).append(true).open(&part).await?;
    let mut stream = resp.bytes_stream();
    let mut since = 0u64;
    while let Some(chunk) = stream.next().await {
        if cancel.load(Ordering::Relaxed) {
            file.flush().await?;
            return Err(Error::Other("download cancelled".into()));
        }
        let chunk = chunk?;
        if let Some(t) = throttle {
            t.take(chunk.len() as u64).await;
        }
        file.write_all(&chunk).await?;
        hasher.update(&chunk);
        have += chunk.len() as u64;
        since += chunk.len() as u64;
        if since >= 4 << 20 {
            since = 0;
            progress(DownloadProgress { downloaded: have, total });
        }
    }
    file.flush().await?;
    file.sync_data().await?;
    drop(file);
    progress(DownloadProgress { downloaded: have, total: total.max(have) });
    if total > 0 && have != total {
        return Err(Error::Http(format!("{url}: the server sent {have} of {total} bytes; resume to continue")));
    }
    if let Some(expected) = sha256 {
        let got = crate::library::shared::hex(&hasher.finalize());
        if !got.eq_ignore_ascii_case(expected) {
            tokio::fs::remove_file(&part).await.ok();
            return Err(Error::Invalid(format!("checksum mismatch for {path}: expected {expected}, got {got}")));
        }
    }
    Ok(Some(()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn content_range_revision_and_refusals() {
        assert_eq!(content_range_total("bytes 0-99/1000"), Some(1000));
        assert_eq!(content_range_total("bytes */5"), Some(5));
        assert_eq!(content_range_total("bytes 0-99/*"), None);
        assert_eq!(content_range_total("items 0-1/2"), None);
        assert_eq!(parse_revision_sha(r#"{"id":"u/r","sha":"0123abcd"}"#).as_deref(), Some("0123abcd"));
        assert_eq!(parse_revision_sha(r#"{"sha":"../x"}"#), None);
        assert_eq!(resolve_url_at("u/r", Some("abc"), "a.gguf"), "https://huggingface.co/u/r/resolve/abc/a.gguf");
        assert_eq!(resolve_url("u/r", "a.gguf"), "https://huggingface.co/u/r/resolve/main/a.gguf");
        let refusal = |s, signed_in| http_error("x", s, signed_in).to_string();
        assert!(refusal(reqwest::StatusCode::UNAUTHORIZED, false).contains("gated"));
        assert!(refusal(reqwest::StatusCode::UNAUTHORIZED, true).contains("Sign in again"));
        assert!(refusal(reqwest::StatusCode::FORBIDDEN, true).contains("no access"));
        assert_eq!(refusal(reqwest::StatusCode::NOT_FOUND, true), http_error("x", reqwest::StatusCode::NOT_FOUND, false).to_string());
    }

    #[test]
    fn tokens_are_checked_and_never_quoted() {
        assert_eq!(clean_token("  hf_abcDEF12345\n").unwrap(), "hf_abcDEF12345");
        for bad in ["", "hf_", "sk-abcdefghijkl", "hf_abc def12345", "Bearer hf_abcDEF12345", "hf_abc\ndef12345"] {
            assert!(clean_token(bad).is_err(), "{bad:?}");
        }
        let e = auth_headers(Some("hf_secret\n12345")).unwrap_err().to_string();
        assert!(!e.contains("secret"), "{e}");
        let h = auth_headers(Some("hf_secret12345")).unwrap();
        assert!(!format!("{h:?}").contains("secret"));
        assert!(auth_headers(None).unwrap().is_empty());
    }

    #[test]
    fn search_results() {
        let body = r#"[
            {"id":"unsloth/Qwen3.6-35B-A3B-GGUF","downloads":120345,"likes":321,"lastModified":"2026-11-01T10:00:00.000Z"},
            {"modelId":"bartowski/Llama-4-GGUF","downloads":5},
            {"downloads":3}
        ]"#;
        let r = parse_search(body).unwrap();
        assert_eq!(r.len(), 2);
        assert_eq!(r[0].id, "unsloth/Qwen3.6-35B-A3B-GGUF");
        assert_eq!(r[0].downloads, 120345);
        assert_eq!(r[0].likes, 321);
        assert_eq!(r[0].last_modified.as_deref(), Some("2026-11-01T10:00:00.000Z"));
        assert_eq!(r[1].id, "bartowski/Llama-4-GGUF");
        assert_eq!(r[1].likes, 0);
        assert!(parse_search(r#"{"error":"x"}"#).is_err());
    }

    #[test]
    fn tree_keeps_gguf_files() {
        let body = r#"[
            {"type":"directory","path":"BF16","size":0},
            {"type":"file","path":"README.md","size":1200},
            {"type":"file","path":"Qwen3.6-UD-Q4_K_XL.gguf","size":135,"lfs":{"oid":"sha256:abc123","size":22100000000}},
            {"type":"file","path":"BF16/model-BF16-00001-of-00002.GGUF","size":50000000000,"lfs":{"oid":"def456","size":50000000000}},
            {"type":"file","path":"mmproj-F16.gguf","size":900}
        ]"#;
        let r = parse_tree(body).unwrap();
        assert_eq!(r.len(), 3);
        assert_eq!(r[0].path, "BF16/model-BF16-00001-of-00002.GGUF");
        assert_eq!(r[0].sha256.as_deref(), Some("def456"));
        assert_eq!(r[1].path, "Qwen3.6-UD-Q4_K_XL.gguf");
        assert_eq!(r[1].size, 22100000000);
        assert_eq!(r[1].sha256.as_deref(), Some("abc123"));
        assert_eq!(r[2].sha256, None);
        assert_eq!(r[2].size, 900);
        assert!(parse_tree("nope").is_err());
    }

    #[test]
    fn model_info_fields() {
        let body = r#"{"id":"unsloth/Qwen3.6-GGUF","downloads":120,"likes":7,"pipeline_tag":"text-generation","gated":false,
            "lastModified":"2026-11-01T00:00:00.000Z","tags":["gguf","license:apache-2.0","region:us","qwen"],
            "cardData":{"base_model":["Qwen/Qwen3.6-35B-A3B"]}}"#;
        let i = parse_model_info(body).unwrap();
        assert_eq!(i.license.as_deref(), Some("apache-2.0"));
        assert_eq!(i.base_model.as_deref(), Some("Qwen/Qwen3.6-35B-A3B"));
        assert!(!i.gated);
        assert_eq!(i.tags, vec!["gguf", "qwen"]);
        let gated = parse_model_info(r#"{"id":"m/x","gated":"manual","cardData":{"license":"llama3"}}"#).unwrap();
        assert!(gated.gated);
        assert_eq!(gated.license.as_deref(), Some("llama3"));
        assert!(parse_model_info("{}").is_err());
    }

    #[test]
    fn quant_labels() {
        let q = |s: &str| gguf_quant(s);
        assert_eq!(q("Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf").as_deref(), Some("UD-Q4_K_XL"));
        assert_eq!(q("Llama-3.1-8B-Instruct-Q4_K_M.gguf").as_deref(), Some("Q4_K_M"));
        assert_eq!(q("model.q8_0.gguf").as_deref(), Some("Q8_0"));
        assert_eq!(q("x-IQ3_M.gguf").as_deref(), Some("IQ3_M"));
        assert_eq!(q("BF16/model-BF16-00001-of-00002.gguf").as_deref(), Some("BF16"));
        assert_eq!(q("gpt-oss-120b-MXFP4.gguf").as_deref(), Some("MXFP4"));
        assert_eq!(q("Q4_K_M/big-Q4_K_M-00002-of-00003.gguf").as_deref(), Some("Q4_K_M"));
        assert_eq!(q("mmproj-F16.gguf").as_deref(), Some("F16"));
        assert_eq!(q("model-Q4_K.gguf"), None);
        assert_eq!(q("model.gguf"), None);
        assert_eq!(q("SQ4_K_MX.gguf"), None, "must be bounded");
        assert_eq!(q("GLM-4.6-UD-Q2_K_XL-00001-of-00003.gguf").as_deref(), Some("UD-Q2_K_XL"));
        assert_eq!(q("Kimi-K2-UD-IQ1_M.gguf").as_deref(), Some("UD-IQ1_M"));
        assert_eq!(q("model-TQ1_0.gguf").as_deref(), Some("TQ1_0"));
        assert_eq!(q("Model-F16-Q4_K_M.gguf").as_deref(), Some("Q4_K_M"), "the last label wins");
    }
}
