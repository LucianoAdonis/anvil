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
    /// Every scalar metadata value as text (`true`, `42`, `0.5`, strings as-is). Arrays appear as
    /// `"[array of N]"`. Keys starting with `tokenizer.ggml.` are left out (they are huge).
    pub metadata: BTreeMap<String, String>,
}

/// Parse a GGUF header from the start of a file. Integer metadata of any integer type
/// (u8..i64) must be accepted for the typed fields above; negative values count as absent.
pub fn parse_gguf_header(bytes: &[u8]) -> Result<GgufInfo> {
    todo!("delegated: see tests")
}

/// Read a GGUF file's header from disk. Reads the first 8 MiB, and retries with 64 MiB and then
/// 512 MiB when the metadata does not fit (large tokenizer vocabularies).
pub fn read_gguf_header(path: &Path) -> Result<GgufInfo> {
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
}
