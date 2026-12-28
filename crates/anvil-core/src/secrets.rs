//! API keys per endpoint (LM Studio's server authentication, vLLM `--api-key`, LocalAI,
//! TabbyAPI), kept out of `settings.json`.
//!
//! Where the key lives:
//! - Windows and macOS: the OS credential store (Windows Credential Manager, macOS Keychain)
//!   through the `keyring` crate, service `anvil`, account = the endpoint.
//! - Linux, or when the credential store fails: `endpoint-keys.secret.json` in the Anvil home,
//!   written with owner-only permissions (0600) on Unix. On Windows that file inherits the
//!   user profile's permissions, which already exclude other non-admin users.
//!
//! `endpoint-keys.json` next to it is an index with no secrets (which endpoints have a key and
//! where it is stored), because a credential store cannot be listed.
//!
//! Keys never go into logs, results, exports or generated integration files; `redact` hides one
//! that slipped into a message.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::{Error, Result};

const SERVICE: &str = "anvil";
const INDEX: &str = "endpoint-keys.json";
const SECRET_FILE: &str = "endpoint-keys.secret.json";

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum KeyBackend {
    /// Windows Credential Manager or macOS Keychain.
    Keychain,
    /// The owner-only file in the Anvil home.
    File,
}

/// An endpoint that has a key. Never carries the key itself.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct KeyEntry {
    pub endpoint: String,
    pub backend: KeyBackend,
    /// The last four characters, for recognising which key is set ("...a1b2").
    pub hint: String,
}

/// `http://localhost:1234/v1/` and `http://127.0.0.1:1234` are the same endpoint.
pub fn normalize_endpoint(url: &str) -> String {
    // Also gives Magnitude's port its /inference path, so a key saved for the bare address is found.
    crate::engines::magnitude::api_base(url).replace("://localhost", "://127.0.0.1").to_ascii_lowercase()
}

fn hint(key: &str) -> String {
    let chars: Vec<char> = key.chars().collect();
    if chars.len() < 8 {
        return "set".into();
    }
    format!("...{}", chars[chars.len() - 4..].iter().collect::<String>())
}

/// Replace every occurrence of `key` in `text` (for error messages that echo a request).
pub fn redact(text: &str, key: &str) -> String {
    if key.len() < 4 { text.to_string() } else { text.replace(key, "[key hidden]") }
}

pub struct KeyStore {
    dir: PathBuf,
    use_keychain: bool,
}

impl KeyStore {
    /// The store for an Anvil home. Uses the OS credential store where Anvil has one.
    pub fn open(dir: impl Into<PathBuf>) -> KeyStore {
        KeyStore { dir: dir.into(), use_keychain: cfg!(any(windows, target_os = "macos")) }
    }

    /// File only (tests, and machines without a credential store).
    pub fn file_only(dir: impl Into<PathBuf>) -> KeyStore {
        KeyStore { dir: dir.into(), use_keychain: false }
    }

    fn index(&self) -> BTreeMap<String, KeyEntry> {
        std::fs::read_to_string(self.dir.join(INDEX)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
    }

    fn save_index(&self, idx: &BTreeMap<String, KeyEntry>) -> Result<()> {
        std::fs::create_dir_all(&self.dir)?;
        std::fs::write(self.dir.join(INDEX), serde_json::to_string_pretty(idx)?)?;
        Ok(())
    }

    fn secrets(&self) -> BTreeMap<String, String> {
        std::fs::read_to_string(self.dir.join(SECRET_FILE)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
    }

    fn save_secrets(&self, s: &BTreeMap<String, String>) -> Result<()> {
        let path = self.dir.join(SECRET_FILE);
        if s.is_empty() {
            let _ = std::fs::remove_file(&path);
            return Ok(());
        }
        std::fs::create_dir_all(&self.dir)?;
        write_private(&path, serde_json::to_string_pretty(s)?.as_bytes())
    }

    /// Endpoints with a key (no secrets).
    pub fn list(&self) -> Vec<KeyEntry> {
        self.index().into_values().collect()
    }

    /// The key for an endpoint, if one is set.
    pub fn get(&self, endpoint: &str) -> Option<String> {
        let ep = normalize_endpoint(endpoint);
        let entry = self.index().get(&ep).cloned()?;
        match entry.backend {
            KeyBackend::Keychain => keychain::get(SERVICE, &ep),
            KeyBackend::File => self.secrets().get(&ep).cloned(),
        }
    }

    /// Store a key. Tries the credential store first, then the owner-only file.
    pub fn set(&self, endpoint: &str, key: &str) -> Result<KeyEntry> {
        let ep = normalize_endpoint(endpoint);
        let key = key.trim();
        if ep.is_empty() || !ep.starts_with("http") {
            return Err(Error::Invalid(format!("not an endpoint: {endpoint}")));
        }
        if key.is_empty() {
            return Err(Error::Invalid("the key is empty".into()));
        }
        let _ = self.clear(&ep);
        let backend = if self.use_keychain && keychain::set(SERVICE, &ep, key) {
            KeyBackend::Keychain
        } else {
            let mut s = self.secrets();
            s.insert(ep.clone(), key.to_string());
            self.save_secrets(&s)?;
            KeyBackend::File
        };
        let entry = KeyEntry { endpoint: ep.clone(), backend, hint: hint(key) };
        let mut idx = self.index();
        idx.insert(ep, entry.clone());
        self.save_index(&idx)?;
        Ok(entry)
    }

    /// Forget an endpoint's key wherever it is stored.
    pub fn clear(&self, endpoint: &str) -> Result<()> {
        let ep = normalize_endpoint(endpoint);
        let mut idx = self.index();
        if let Some(e) = idx.remove(&ep) {
            if e.backend == KeyBackend::Keychain {
                keychain::delete(SERVICE, &ep);
            }
            self.save_index(&idx)?;
        }
        let mut s = self.secrets();
        if s.remove(&ep).is_some() {
            self.save_secrets(&s)?;
        }
        Ok(())
    }
}

/// Write a file only its owner can read (0600 on macOS and Linux). Windows keeps the per-user
/// ACL the Anvil home already has.
#[cfg(unix)]
pub(crate) fn write_private(path: &Path, bytes: &[u8]) -> Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let mut f = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(path)?;
    f.write_all(bytes)?;
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    Ok(())
}

#[cfg(not(unix))]
pub(crate) fn write_private(path: &Path, bytes: &[u8]) -> Result<()> {
    std::fs::write(path, bytes)?;
    Ok(())
}

#[cfg(any(windows, target_os = "macos"))]
mod keychain {
    pub fn get(service: &str, account: &str) -> Option<String> {
        keyring::Entry::new(service, account).ok()?.get_password().ok()
    }
    pub fn set(service: &str, account: &str, key: &str) -> bool {
        keyring::Entry::new(service, account).and_then(|e| e.set_password(key)).is_ok()
    }
    pub fn delete(service: &str, account: &str) {
        if let Ok(e) = keyring::Entry::new(service, account) {
            let _ = e.delete_credential();
        }
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod keychain {
    pub fn get(_: &str, _: &str) -> Option<String> {
        None
    }
    pub fn set(_: &str, _: &str, _: &str) -> bool {
        false
    }
    pub fn delete(_: &str, _: &str) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_hugging_face_token_is_kept_under_its_own_address() {
        let dir = tempfile::tempdir().unwrap();
        let store = KeyStore::file_only(dir.path());
        assert_eq!(store.set(crate::hf::HF, "hf_abcdefgha1b2").unwrap().endpoint, crate::hf::HF);
        assert_eq!(store.get(crate::hf::HF).as_deref(), Some("hf_abcdefgha1b2"));
    }

    #[test]
    fn normalizes_endpoints() {
        assert_eq!(normalize_endpoint("http://localhost:1234/v1/"), "http://127.0.0.1:1234");
        assert_eq!(normalize_endpoint(" HTTP://127.0.0.1:8000 "), "http://127.0.0.1:8000");
    }

    #[test]
    fn file_store_round_trip_keeps_secrets_out_of_the_index() {
        let dir = tempfile::tempdir().unwrap();
        let s = KeyStore::file_only(dir.path());
        assert_eq!(s.get("http://127.0.0.1:1234"), None);
        let e = s.set("http://localhost:1234/v1", "sk-lm-abcdef123456").unwrap();
        assert_eq!((e.backend, e.hint.as_str()), (KeyBackend::File, "...3456"));
        assert_eq!(s.get("http://127.0.0.1:1234").as_deref(), Some("sk-lm-abcdef123456"));
        let index = std::fs::read_to_string(dir.path().join(INDEX)).unwrap();
        assert!(!index.contains("abcdef"), "index holds no secret: {index}");
        assert_eq!(s.list().len(), 1);
        s.set("http://127.0.0.1:1234", "second-key-9999").unwrap();
        assert_eq!(s.get("http://127.0.0.1:1234").as_deref(), Some("second-key-9999"));
        s.clear("http://127.0.0.1:1234").unwrap();
        assert_eq!(s.get("http://127.0.0.1:1234"), None);
        assert!(s.list().is_empty());
        assert!(!dir.path().join(SECRET_FILE).exists(), "an empty secret file is removed");
    }

    #[test]
    fn rejects_empty_input_and_redacts() {
        let dir = tempfile::tempdir().unwrap();
        let s = KeyStore::file_only(dir.path());
        assert!(s.set("http://127.0.0.1:1", "  ").is_err());
        assert!(s.set("not a url", "k").is_err());
        assert_eq!(redact("Bearer sk-123456 failed", "sk-123456"), "Bearer [key hidden] failed");
        assert_eq!(hint("abc"), "set");
    }

    #[cfg(unix)]
    #[test]
    fn secret_file_is_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        KeyStore::file_only(dir.path()).set("http://127.0.0.1:8000", "vllm-key-123456").unwrap();
        let mode = std::fs::metadata(dir.path().join(SECRET_FILE)).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
    }
}
