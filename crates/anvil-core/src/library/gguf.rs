//! A small GGUF header reader: enough metadata to name a model and estimate its memory use.
//!
//! Format (little-endian throughout):
//! - magic: 4 bytes `GGUF`
//! - version: u32 (2 or 3 are accepted; anything else is `Error::Invalid`)
//! - tensor_count: u64
//! - metadata_kv_count: u64
//! - then `metadata_kv_count` entries of: key (gguf string), value_type (u32), value
//!
//! A gguf string is a u64 byte length followed by that many UTF-8 bytes (invalid UTF-8 is replaced
//! lossily). Value types: 0 u8, 1 i8, 2 u16, 3 i16, 4 u32, 5 i32, 6 f32, 7 bool (1 byte), 8 string,
//! 9 array (u32 element type, u64 count, then the elements), 10 u64, 11 i64, 12 f64.
//! An unknown type id is `Error::Invalid`. Running out of bytes anywhere is `Error::Parse`
//! (the caller may then retry with more of the file).

use std::collections::BTreeMap;
use std::io::Read;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::{Error, Result};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct GgufInfo {
    pub version: u32,
    pub tensor_count: u64,
    /// `general.architecture`, e.g. "llama", "qwen3moe".
    pub architecture: Option<String>,
    /// `general.name`
    pub name: Option<String>,
    /// `general.file_type` (llama.cpp ftype id)
    pub file_type: Option<u32>,
    /// `<arch>.block_count`
    pub block_count: Option<u64>,
    /// `<arch>.context_length` (trained context)
    pub context_length: Option<u64>,
    /// `<arch>.embedding_length`
    pub embedding_length: Option<u64>,
    /// `<arch>.attention.head_count`
    pub head_count: Option<u64>,
    /// `<arch>.attention.head_count_kv`. Some models store a per-layer array: use its maximum.
    pub head_count_kv: Option<u64>,
    /// `<arch>.attention.key_length`
    pub key_length: Option<u64>,
    /// `<arch>.attention.value_length`
    pub value_length: Option<u64>,
    /// `<arch>.expert_count` (mixture-of-experts models)
    pub expert_count: Option<u64>,
    /// `<arch>.attention.head_count_kv` when the header stores it per layer (an array). A zero
    /// entry is a layer without a KV cache (a recurrent or convolution layer in hybrid models
    /// such as Jamba, Nemotron-H, Granite 4 or LFM2).
    #[serde(default)]
    pub head_count_kv_per_layer: Option<Vec<u64>>,
    /// `<arch>.full_attention_interval`: in hybrid models such as Qwen3-Next, Qwen3.5 and
    /// Qwen3.6 only every n-th layer uses full attention (and keeps a KV cache); the others are
    /// linear-attention (recurrent) layers with a fixed-size state.
    #[serde(default)]
    pub full_attention_interval: Option<u64>,
    /// `<arch>.ssm.*`: the recurrent-state shape of hybrid and state-space models.
    #[serde(default)]
    pub ssm: Option<SsmShape>,
    /// `<arch>.attention.sliding_window`: tokens a sliding-window (SWA) layer attends to.
    #[serde(default)]
    pub sliding_window: Option<u64>,
    /// `<arch>.attention.sliding_window_pattern` as an integer n (layer `i` is a window layer
    /// unless `i % n == n - 1`, llama.cpp's `set_swa_pattern`).
    #[serde(default)]
    pub sliding_window_pattern: Option<u64>,
    /// `<arch>.attention.sliding_window_pattern` as a per-layer array (true: a window layer).
    #[serde(default)]
    pub sliding_window_layers: Option<Vec<bool>>,
    /// `<arch>.attention.key_length_swa` / `value_length_swa` (Gemma 4: window layers have
    /// their own head size).
    #[serde(default)]
    pub key_length_swa: Option<u64>,
    #[serde(default)]
    pub value_length_swa: Option<u64>,
    /// `<arch>.attention.shared_kv_layers`: the last n layers reuse an earlier layer's cache.
    #[serde(default)]
    pub shared_kv_layers: Option<u64>,
    /// Vocabulary size: `<arch>.vocab_size`, or the length of `tokenizer.ggml.tokens`.
    #[serde(default)]
    pub vocab_size: Option<u64>,
    /// Every scalar metadata value as text (`true`, `42`, `0.5`, strings as-is). Arrays appear as
    /// `"[array of N]"`. Keys starting with `tokenizer.ggml.` are left out (they are huge).
    pub metadata: BTreeMap<String, String>,
}

/// Shape of a recurrent (state-space or linear-attention) layer, from `<arch>.ssm.*`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct SsmShape {
    /// `ssm.conv_kernel`
    pub conv_kernel: u64,
    /// `ssm.state_size`
    pub state_size: u64,
    /// `ssm.inner_size`
    pub inner_size: u64,
    /// `ssm.group_count` (0 when absent, as in Mamba 1)
    pub group_count: u64,
}

/// Parse a GGUF header from the start of a file. Integer metadata of any integer type
/// (u8..i64) must be accepted for the typed fields above; negative values count as absent.
pub fn parse_gguf_header(bytes: &[u8]) -> Result<GgufInfo> {
    let mut r = Reader { data: bytes, pos: 0 };
    if r.take(4)? != b"GGUF" {
        return Err(Error::Invalid("not a GGUF file (bad magic)".into()));
    }
    let version = r.u32()?;
    if version != 2 && version != 3 {
        return Err(Error::Invalid(format!("unsupported GGUF version {version}")));
    }
    let tensor_count = r.u64()?;
    let kv_count = r.u64()?;
    let mut values: BTreeMap<String, Value> = BTreeMap::new();
    for _ in 0..kv_count {
        let key = r.string()?;
        let ty = r.u32()?;
        let v = r.value(ty)?;
        values.insert(key, v);
    }

    let mut info = GgufInfo { version, tensor_count, ..Default::default() };
    let text = |k: &str| match values.get(k) {
        Some(Value::Str(s)) => Some(s.clone()),
        _ => None,
    };
    info.architecture = text("general.architecture");
    info.name = text("general.name");
    info.file_type = values.get("general.file_type").and_then(Value::as_u64).map(|v| v as u32);
    if let Some(arch) = info.architecture.clone() {
        let num = |suffix: &str| values.get(&format!("{arch}.{suffix}")).and_then(Value::as_u64);
        info.block_count = num("block_count");
        info.context_length = num("context_length");
        info.embedding_length = num("embedding_length");
        info.head_count = num("attention.head_count");
        info.head_count_kv = num("attention.head_count_kv");
        info.key_length = num("attention.key_length");
        info.value_length = num("attention.value_length");
        info.expert_count = num("expert_count");
        if let Some(Value::Array(_, ints)) = values.get(&format!("{arch}.attention.head_count_kv")) {
            info.head_count_kv_per_layer = Some(ints.iter().map(|i| u64::try_from(*i).unwrap_or(0)).collect());
        }
        info.full_attention_interval = num("full_attention_interval");
        info.sliding_window = num("attention.sliding_window");
        match values.get(&format!("{arch}.attention.sliding_window_pattern")) {
            Some(Value::Array(_, ints)) => info.sliding_window_layers = Some(ints.iter().map(|i| *i != 0).collect()),
            Some(v) => info.sliding_window_pattern = v.as_u64(),
            None => {}
        }
        info.key_length_swa = num("attention.key_length_swa");
        info.value_length_swa = num("attention.value_length_swa");
        info.shared_kv_layers = num("attention.shared_kv_layers");
        info.vocab_size = num("vocab_size").or(match values.get("tokenizer.ggml.tokens") {
            Some(Value::Array(n, _)) => Some(*n),
            _ => None,
        });
        if let (Some(state_size), Some(inner_size)) = (num("ssm.state_size"), num("ssm.inner_size")) {
            info.ssm = Some(SsmShape {
                conv_kernel: num("ssm.conv_kernel").unwrap_or(0),
                state_size,
                inner_size,
                group_count: num("ssm.group_count").unwrap_or(0),
            });
        }
    }
    info.metadata = values
        .into_iter()
        .filter(|(k, _)| !k.starts_with("tokenizer.ggml."))
        .map(|(k, v)| (k, v.to_text()))
        .collect();
    Ok(info)
}

enum Value {
    Int(i128),
    Float(f64),
    Bool(bool),
    Str(String),
    /// Element count, plus the integer elements (kept only for small integer arrays).
    Array(u64, Vec<i128>),
}

impl Value {
    /// Non-negative integer value; for an integer array, its maximum (per-layer values).
    fn as_u64(&self) -> Option<u64> {
        match self {
            Value::Int(i) if *i >= 0 => u64::try_from(*i).ok(),
            Value::Array(_, ints) => ints.iter().copied().filter(|i| *i >= 0).max().and_then(|i| u64::try_from(i).ok()),
            _ => None,
        }
    }

    fn to_text(&self) -> String {
        match self {
            Value::Int(i) => i.to_string(),
            Value::Float(f) => f.to_string(),
            Value::Bool(b) => b.to_string(),
            Value::Str(s) => s.clone(),
            Value::Array(n, _) => format!("[array of {n}]"),
        }
    }
}

/// Nested array levels a GGUF value may have (real files use one).
const MAX_ARRAY_DEPTH: u32 = 8;

struct Reader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        let end = self.pos.checked_add(n).filter(|e| *e <= self.data.len());
        let Some(end) = end else {
            return Err(Error::Parse(format!("GGUF header truncated at byte {}", self.pos)));
        };
        let s = &self.data[self.pos..end];
        self.pos = end;
        Ok(s)
    }
    fn arr<const N: usize>(&mut self) -> Result<[u8; N]> {
        Ok(self.take(N)?.try_into().expect("length checked"))
    }
    fn u32(&mut self) -> Result<u32> {
        Ok(u32::from_le_bytes(self.arr()?))
    }
    fn u64(&mut self) -> Result<u64> {
        Ok(u64::from_le_bytes(self.arr()?))
    }
    fn string(&mut self) -> Result<String> {
        let len = self.u64()?;
        let len = usize::try_from(len).map_err(|_| Error::Parse("string length overflows".into()))?;
        Ok(String::from_utf8_lossy(self.take(len)?).into_owned())
    }
    fn int(&mut self, ty: u32) -> Result<Option<i128>> {
        Ok(Some(match ty {
            0 => self.arr::<1>()?[0] as i128,
            1 => self.arr::<1>()?[0] as i8 as i128,
            2 => u16::from_le_bytes(self.arr()?) as i128,
            3 => i16::from_le_bytes(self.arr()?) as i128,
            4 => u32::from_le_bytes(self.arr()?) as i128,
            5 => i32::from_le_bytes(self.arr()?) as i128,
            10 => u64::from_le_bytes(self.arr()?) as i128,
            11 => i64::from_le_bytes(self.arr()?) as i128,
            _ => return Ok(None),
        }))
    }
    fn value(&mut self, ty: u32) -> Result<Value> {
        self.value_at(ty, 0)
    }
    /// `depth` counts nested arrays: a malformed 24 KB file nested them until the stack
    /// overflowed and the app died with no crash note.
    fn value_at(&mut self, ty: u32, depth: u32) -> Result<Value> {
        if let Some(i) = self.int(ty)? {
            return Ok(Value::Int(i));
        }
        Ok(match ty {
            6 => Value::Float(f32::from_le_bytes(self.arr()?) as f64),
            7 => Value::Bool(self.arr::<1>()?[0] != 0),
            8 => Value::Str(self.string()?),
            12 => Value::Float(f64::from_le_bytes(self.arr()?)),
            9 => {
                if depth >= MAX_ARRAY_DEPTH {
                    return Err(Error::Invalid(format!("GGUF arrays nested more than {MAX_ARRAY_DEPTH} deep")));
                }
                let elem = self.u32()?;
                let count = self.u64()?;
                // Every element takes at least one byte, so a count beyond the bytes left is a
                // truncated read (or a broken file), never a reason to loop billions of times.
                let left = (self.data.len() - self.pos) as u64;
                if count > left {
                    return Err(Error::Parse(format!("GGUF array of {count} items does not fit in the {left} bytes read")));
                }
                let mut ints = Vec::new();
                for _ in 0..count {
                    match self.value_at(elem, depth + 1)? {
                        Value::Int(i) if ints.len() < 4096 => ints.push(i),
                        // Per-layer flags (`sliding_window_pattern`) are bool arrays.
                        Value::Bool(b) if ints.len() < 4096 => ints.push(i128::from(b)),
                        _ => {}
                    }
                }
                Value::Array(count, ints)
            }
            other => return Err(Error::Invalid(format!("unknown GGUF value type {other}"))),
        })
    }
}

/// Headers read recently, keyed by path, size and modification time (a changed file is read
/// again). Profile edits, fit estimates and router starts read the same few files over and over.
type HeaderKey = (std::path::PathBuf, u64, Option<std::time::SystemTime>);
static HEADER_CACHE: std::sync::Mutex<Vec<(HeaderKey, GgufInfo)>> = std::sync::Mutex::new(Vec::new());
const HEADER_CACHE_MAX: usize = 64;

/// Read a GGUF file's header from disk, from a small cache when the file has not changed.
pub fn read_gguf_header(path: &Path) -> Result<GgufInfo> {
    let meta = std::fs::metadata(path).map_err(|e| Error::io_at(path, e))?;
    let key: HeaderKey = (path.to_path_buf(), meta.len(), meta.modified().ok());
    if let Ok(mut c) = HEADER_CACHE.lock() {
        if let Some(i) = c.iter().position(|(k, _)| *k == key) {
            // Most recently used goes last.
            let hit = c.remove(i);
            let info = hit.1.clone();
            c.push(hit);
            return Ok(info);
        }
    }
    let info = read_gguf_header_uncached(path)?;
    if let Ok(mut c) = HEADER_CACHE.lock() {
        c.retain(|(k, _)| k.0 != key.0);
        if c.len() >= HEADER_CACHE_MAX {
            c.remove(0);
        }
        c.push((key, info.clone()));
    }
    Ok(info)
}

/// Read a GGUF file's header from disk. Reads the first 8 MiB, and retries with 64 MiB and then
/// 512 MiB when the metadata does not fit (large tokenizer vocabularies).
fn read_gguf_header_uncached(path: &Path) -> Result<GgufInfo> {
    let mut last = Error::Parse("empty file".into());
    for limit in [8u64 << 20, 64 << 20, 512 << 20] {
        let mut buf = Vec::new();
        std::fs::File::open(path)?.take(limit).read_to_end(&mut buf)?;
        let whole_file = (buf.len() as u64) < limit;
        match parse_gguf_header(&buf) {
            Ok(info) => return Ok(info),
            Err(Error::Parse(e)) if !whole_file => last = Error::Parse(e),
            Err(e) => return Err(e),
        }
    }
    Err(last)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deeply_nested_arrays_are_refused_without_overflowing_the_stack() {
        // An array of arrays of arrays..., about 24 KB, like the file that crashed the app.
        let mut w = W::new(3, 0, 1);
        w.key("evil", 9);
        for _ in 0..2000 {
            w.0.extend(9u32.to_le_bytes()); // element type: array
            w.0.extend(1u64.to_le_bytes()); // one element
        }
        w.0.extend(4u32.to_le_bytes());
        w.0.extend(0u64.to_le_bytes());
        let e = parse_gguf_header(&w.0).unwrap_err().to_string();
        assert!(e.contains("nested"), "{e}");
    }

    #[test]
    fn an_array_count_beyond_the_data_is_an_error() {
        let mut w = W::new(3, 0, 1);
        w.key("big", 9);
        w.0.extend(4u32.to_le_bytes());
        w.0.extend(u64::MAX.to_le_bytes());
        assert!(parse_gguf_header(&w.0).is_err());
    }

    /// Minimal GGUF writer for tests.
    struct W(Vec<u8>);
    impl W {
        fn new(version: u32, tensors: u64, kv: u64) -> W {
            let mut v = b"GGUF".to_vec();
            v.extend(version.to_le_bytes());
            v.extend(tensors.to_le_bytes());
            v.extend(kv.to_le_bytes());
            W(v)
        }
        fn s(&mut self, s: &str) {
            self.0.extend((s.len() as u64).to_le_bytes());
            self.0.extend(s.as_bytes());
        }
        fn key(&mut self, k: &str, ty: u32) {
            self.s(k);
            self.0.extend(ty.to_le_bytes());
        }
        fn kv_str(&mut self, k: &str, v: &str) {
            self.key(k, 8);
            self.s(v);
        }
        fn kv_u32(&mut self, k: &str, v: u32) {
            self.key(k, 4);
            self.0.extend(v.to_le_bytes());
        }
        fn kv_u64(&mut self, k: &str, v: u64) {
            self.key(k, 10);
            self.0.extend(v.to_le_bytes());
        }
        fn kv_i32(&mut self, k: &str, v: i32) {
            self.key(k, 5);
            self.0.extend(v.to_le_bytes());
        }
        fn kv_f32(&mut self, k: &str, v: f32) {
            self.key(k, 6);
            self.0.extend(v.to_le_bytes());
        }
        fn kv_bool(&mut self, k: &str, v: bool) {
            self.key(k, 7);
            self.0.push(v as u8);
        }
        fn kv_arr_u32(&mut self, k: &str, vals: &[u32]) {
            self.key(k, 9);
            self.0.extend(4u32.to_le_bytes());
            self.0.extend((vals.len() as u64).to_le_bytes());
            for v in vals {
                self.0.extend(v.to_le_bytes());
            }
        }
        fn kv_arr_str(&mut self, k: &str, vals: &[&str]) {
            self.key(k, 9);
            self.0.extend(8u32.to_le_bytes());
            self.0.extend((vals.len() as u64).to_le_bytes());
            for v in vals {
                self.s(v);
            }
        }
    }

    fn qwen_like() -> Vec<u8> {
        let mut w = W::new(3, 579, 14);
        w.kv_str("general.architecture", "qwen3moe");
        w.kv_str("general.name", "Qwen3.6 35B A3B");
        w.kv_u32("general.file_type", 15);
        w.kv_u32("qwen3moe.block_count", 48);
        w.kv_u64("qwen3moe.context_length", 262144);
        w.kv_u32("qwen3moe.embedding_length", 2048);
        w.kv_u32("qwen3moe.attention.head_count", 32);
        w.kv_u32("qwen3moe.attention.head_count_kv", 4);
        w.kv_u32("qwen3moe.attention.key_length", 128);
        w.kv_u32("qwen3moe.attention.value_length", 128);
        w.kv_i32("qwen3moe.expert_count", 128);
        w.kv_f32("qwen3moe.rope.freq_base", 1000000.0);
        w.kv_bool("general.quantized", true);
        w.kv_arr_str("tokenizer.ggml.tokens", &["a", "b", "c"]);
        w.0
    }

    #[test]
    fn profile_preview_uses_the_same_complete_files_as_the_command() {
        use crate::{engines::EngineKind, library::fit::{MemoryBudget, profile_estimate_for}, profiles::Profile};
        let dir = tempfile::tempdir().unwrap();
        let first = dir.path().join("Qwen-Q4-00001-of-00002.gguf");
        std::fs::write(&first, qwen_like()).unwrap();
        let p = Profile { engine: EngineKind::LlamaCpp, context: Some(8192), model: first.display().to_string(), ..Default::default() };
        let budget = MemoryBudget { vram_bytes: 8 << 30, ram_bytes: 16 << 30, unified: false, gpu_share: 1.0 };
        let check = |profile: &Profile| profile_estimate_for(&first, &profile.with_auto_mmproj(None), &budget);
        assert!(check(&p).unwrap_err().contains("all parts"));
        std::fs::write(dir.path().join("Qwen-Q4-00002-of-00002.gguf"), b"weights").unwrap();
        let plain = check(&p).unwrap();
        assert!(plain.notes.iter().any(|n| n.contains("2 parts")));
        std::fs::write(dir.path().join("mmproj-F16.gguf"), b"vision").unwrap();
        assert_eq!(check(&p).unwrap().total_bytes, plain.total_bytes + 6);
        assert_eq!(check(&Profile { mmproj: Some("off".into()), ..p.clone() }).unwrap(), plain);
        let gone = dir.path().join("gone.gguf").display().to_string();
        assert!(check(&Profile { mmproj: Some(gone), ..p }).unwrap_err().contains("vision projector"));
    }

    #[test]
    fn parses_typed_fields() {
        let info = parse_gguf_header(&qwen_like()).unwrap();
        assert_eq!(info.version, 3);
        assert_eq!(info.tensor_count, 579);
        assert_eq!(info.architecture.as_deref(), Some("qwen3moe"));
        assert_eq!(info.name.as_deref(), Some("Qwen3.6 35B A3B"));
        assert_eq!(info.file_type, Some(15));
        assert_eq!(info.block_count, Some(48));
        assert_eq!(info.context_length, Some(262144));
        assert_eq!(info.embedding_length, Some(2048));
        assert_eq!(info.head_count, Some(32));
        assert_eq!(info.head_count_kv, Some(4));
        assert_eq!(info.key_length, Some(128));
        assert_eq!(info.value_length, Some(128));
        assert_eq!(info.expert_count, Some(128));
    }

    #[test]
    fn metadata_text_and_tokenizer_skipped() {
        let info = parse_gguf_header(&qwen_like()).unwrap();
        assert_eq!(info.metadata.get("general.quantized").map(String::as_str), Some("true"));
        assert_eq!(info.metadata.get("qwen3moe.block_count").map(String::as_str), Some("48"));
        assert_eq!(info.metadata.get("qwen3moe.rope.freq_base").map(String::as_str), Some("1000000"));
        assert_eq!(info.metadata.get("general.architecture").map(String::as_str), Some("qwen3moe"));
        assert!(!info.metadata.keys().any(|k| k.starts_with("tokenizer.ggml.")));
    }

    #[test]
    fn per_layer_kv_heads_take_the_maximum_and_arrays_are_summarised() {
        let mut w = W::new(3, 1, 2);
        w.kv_str("general.architecture", "gemma3");
        w.kv_arr_u32("gemma3.attention.head_count_kv", &[8, 8, 16, 8]);
        let info = parse_gguf_header(&w.0).unwrap();
        assert_eq!(info.head_count_kv, Some(16));
        assert_eq!(info.metadata.get("gemma3.attention.head_count_kv").map(String::as_str), Some("[array of 4]"));
    }

    /// The keys of a real Qwen3.6-35B-A3B header (`qwen35moe`, read from
    /// `Qwen3.6-35B-A3B-...-Q4_K_M.gguf` on the reference PC on 2026-11-30).
    fn qwen36_hybrid() -> Vec<u8> {
        let mut w = W::new(3, 733, 14);
        w.kv_str("general.architecture", "qwen35moe");
        w.kv_u32("qwen35moe.block_count", 40);
        w.kv_u32("qwen35moe.context_length", 262144);
        w.kv_u32("qwen35moe.embedding_length", 2048);
        w.kv_u32("qwen35moe.attention.head_count", 16);
        w.kv_u32("qwen35moe.attention.head_count_kv", 2);
        w.kv_u32("qwen35moe.attention.key_length", 256);
        w.kv_u32("qwen35moe.attention.value_length", 256);
        w.kv_u32("qwen35moe.ssm.conv_kernel", 4);
        w.kv_u32("qwen35moe.ssm.state_size", 128);
        w.kv_u32("qwen35moe.ssm.group_count", 16);
        w.kv_u32("qwen35moe.ssm.time_step_rank", 32);
        w.kv_u32("qwen35moe.ssm.inner_size", 4096);
        w.kv_u32("qwen35moe.full_attention_interval", 4);
        w.0
    }

    #[test]
    fn hybrid_attention_keys() {
        let info = parse_gguf_header(&qwen36_hybrid()).unwrap();
        assert_eq!(info.full_attention_interval, Some(4));
        assert_eq!(info.head_count_kv_per_layer, None);
        assert_eq!(info.ssm, Some(SsmShape { conv_kernel: 4, state_size: 128, inner_size: 4096, group_count: 16 }));
        let plain = parse_gguf_header(&qwen_like()).unwrap();
        assert_eq!((plain.full_attention_interval, plain.ssm), (None, None));
    }

    #[test]
    fn sliding_window_keys_and_vocabulary() {
        // Gemma 4 style: a per-layer bool pattern, its own head size for window layers.
        let mut w = W::new(3, 1, 7);
        w.kv_str("general.architecture", "gemma4");
        w.kv_u32("gemma4.attention.sliding_window", 1024);
        w.key("gemma4.attention.sliding_window_pattern", 9);
        w.0.extend(7u32.to_le_bytes());
        w.0.extend(3u64.to_le_bytes());
        w.0.extend([1u8, 1, 0]);
        w.kv_u32("gemma4.attention.key_length_swa", 256);
        w.kv_u32("gemma4.attention.value_length_swa", 256);
        w.kv_u32("gemma4.attention.shared_kv_layers", 2);
        w.kv_arr_str("tokenizer.ggml.tokens", &["a", "b", "c"]);
        let info = parse_gguf_header(&w.0).unwrap();
        assert_eq!(info.sliding_window, Some(1024));
        assert_eq!(info.sliding_window_layers, Some(vec![true, true, false]));
        assert_eq!(info.sliding_window_pattern, None);
        assert_eq!((info.key_length_swa, info.value_length_swa, info.shared_kv_layers), (Some(256), Some(256), Some(2)));
        assert_eq!(info.vocab_size, Some(3));
        // An integer pattern (Gemma 3 files may carry one).
        let mut w = W::new(3, 1, 2);
        w.kv_str("general.architecture", "gemma3");
        w.kv_u32("gemma3.attention.sliding_window_pattern", 6);
        let info = parse_gguf_header(&w.0).unwrap();
        assert_eq!((info.sliding_window_pattern, info.sliding_window_layers), (Some(6), None));
    }

    #[test]
    fn per_layer_kv_heads_are_kept_in_order() {
        let mut w = W::new(3, 1, 2);
        w.kv_str("general.architecture", "jamba");
        w.kv_arr_u32("jamba.attention.head_count_kv", &[0, 0, 0, 8, 0, 0, 0, 8]);
        let info = parse_gguf_header(&w.0).unwrap();
        assert_eq!(info.head_count_kv_per_layer, Some(vec![0, 0, 0, 8, 0, 0, 0, 8]));
        assert_eq!(info.head_count_kv, Some(8));
    }

    #[test]
    fn version_2_is_accepted() {
        let mut w = W::new(2, 0, 1);
        w.kv_str("general.architecture", "llama");
        assert_eq!(parse_gguf_header(&w.0).unwrap().architecture.as_deref(), Some("llama"));
    }

    #[test]
    fn bad_magic_and_version() {
        assert!(matches!(parse_gguf_header(b"GGML\x03\0\0\0"), Err(Error::Invalid(_))));
        let w = W::new(9, 0, 0);
        assert!(matches!(parse_gguf_header(&w.0), Err(Error::Invalid(_))));
    }

    #[test]
    fn truncated_is_a_parse_error() {
        let full = qwen_like();
        for cut in [3usize, 10, 30, full.len() - 5] {
            assert!(matches!(parse_gguf_header(&full[..cut]), Err(Error::Parse(_))), "cut at {cut}");
        }
    }

    #[test]
    fn unknown_value_type() {
        let mut w = W::new(3, 0, 1);
        w.key("x", 99);
        assert!(matches!(parse_gguf_header(&w.0), Err(Error::Invalid(_))));
    }

    #[test]
    fn reads_from_disk() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("m.gguf");
        let mut bytes = qwen_like();
        bytes.extend(vec![0u8; 4096]);
        std::fs::write(&p, &bytes).unwrap();
        assert_eq!(read_gguf_header(&p).unwrap().block_count, Some(48));
    }

    #[test]
    fn cached_headers_are_read_again_when_the_file_changes() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("c.gguf");
        let mut bytes = qwen_like();
        bytes.extend(vec![0u8; 4096]);
        std::fs::write(&p, &bytes).unwrap();
        assert_eq!(read_gguf_header(&p).unwrap().block_count, Some(48));
        // Same file: from the cache.
        assert_eq!(read_gguf_header(&p).unwrap().block_count, Some(48));
        // A different size is a different file: read again (and now it does not parse).
        std::fs::write(&p, b"nope").unwrap();
        assert!(read_gguf_header(&p).is_err());
    }
}
