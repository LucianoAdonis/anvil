use serde::{Serialize, Serializer};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("http error: {0}")]
    Http(String),
    #[error("parse error: {0}")]
    Parse(String),
    #[error("invalid input: {0}")]
    Invalid(String),
    #[error("{0}")]
    Other(String),
}

impl From<reqwest::Error> for Error {
    /// Keeps the causes: reqwest's own message only names the URL, the reason ("connection
    /// refused", "timed out", a TLS error) is in its sources.
    fn from(e: reqwest::Error) -> Self {
        Error::Http(error_chain(&e))
    }
}

/// The error with its causes ("error sending request ...: connection refused"), so a failure
/// says why instead of only which URL.
pub fn error_chain(e: &dyn std::error::Error) -> String {
    let mut out = e.to_string();
    let mut src = e.source();
    while let Some(s) = src {
        let t = s.to_string();
        if !out.contains(&t) {
            out.push_str(": ");
            out.push_str(&t);
        }
        src = s.source();
    }
    out
}

impl Error {
    /// An io error that names the file it was about (a bare `?` on a fs call only says "Access
    /// is denied").
    pub fn io_at(path: &std::path::Path, e: std::io::Error) -> Error {
        Error::Other(format!("could not use {}: {e}", path.display()))
    }
}

impl From<serde_json::Error> for Error {
    fn from(e: serde_json::Error) -> Self {
        Error::Parse(e.to_string())
    }
}

impl From<toml::de::Error> for Error {
    fn from(e: toml::de::Error) -> Self {
        Error::Parse(e.to_string())
    }
}

impl From<toml::ser::Error> for Error {
    fn from(e: toml::ser::Error) -> Self {
        Error::Parse(e.to_string())
    }
}

/// Errors cross the Tauri boundary as plain strings.
impl Serialize for Error {
    fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

pub type Result<T> = std::result::Result<T, Error>;
