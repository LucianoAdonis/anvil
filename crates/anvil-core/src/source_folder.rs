//! A folder on this PC that a chat asks about: a code project, or a folder of documents.
//!
//! Read-only. `Index` holds the text of the files in memory (nothing is written, nothing leaves
//! the machine from here), and `search` picks the parts whose words fit a question, so a model of
//! any size gets a few pages instead of the whole folder. Hidden files, what `.gitignore` leaves
//! out, generated folders and files that usually hold keys are never read; links are not followed.
//!
//! PDF and Office files are read by the window (`src/lib/documents.ts`), which hands their text
//! back with `set_document`.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::SystemTime;

use serde::Serialize;

use crate::{Error, Result};

/// Most files kept, most bytes of one text file, of all text and of one PDF or Office file.
pub const MAX_FILES: usize = 5_000;
pub const MAX_TEXT_FILE: u64 = 1024 * 1024;
pub const MAX_TEXT: usize = 48 * 1024 * 1024;
pub const MAX_DOCUMENTS: usize = 200;
pub const MAX_DOCUMENT: u64 = 50 * 1024 * 1024;
const MAX_DOCUMENT_TEXT: usize = 4 * 1024 * 1024;
/// Entries looked at before the walk stops.
const MAX_WALK: usize = 200_000;

/// Folders that hold what tools produce or download, not what people wrote.
const GENERATED: &[&str] = &[
    "node_modules", "bower_components", "target", "dist", "build", "out", "vendor", "venv", "env", "__pycache__", "site-packages", "coverage", "obj", "Pods", "DerivedData", "$RECYCLE.BIN",
    "System Volume Information",
];
const LOCKS: &[&str] = &["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "cargo.lock", "poetry.lock", "uv.lock", "composer.lock", "gemfile.lock", "go.sum"];
const DOCUMENTS: &[&str] = &["pdf", "docx", "pptx", "odt", "xlsx", "xlsm", "ods"];
/// Never text, whatever their first bytes look like.
const BINARY: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "icns", "heic", "svg", "mp3", "wav", "flac", "ogg", "m4a", "mp4", "mov", "mkv", "avi", "webm", "zip", "gz", "tgz", "xz", "zst", "7z", "rar",
    "tar", "jar", "exe", "dll", "so", "dylib", "a", "o", "lib", "bin", "gguf", "safetensors", "pt", "pth", "onnx", "npy", "woff", "woff2", "ttf", "otf", "eot", "db", "sqlite", "sqlite3", "iso", "dmg",
    "msi", "doc", "xls", "xlsb", "ppt", "rtf", "map", "class", "pyc", "wasm", "psd", "parquet",
];

/// Files that usually hold a key or a password.
fn looks_private(name: &str) -> bool {
    let n = name.to_lowercase();
    let stem = n.split('.').next().unwrap_or_default();
    let ext = n.rsplit_once('.').map(|(_, e)| e).unwrap_or_default();
    matches!(ext, "env" | "pem" | "key" | "pfx" | "p12" | "ppk" | "kdbx" | "keystore" | "jks" | "ovpn" | "tfstate" | "tfvars")
        || matches!(stem, "credentials" | "credential" | "secrets" | "secret" | "passwords" | "password" | "id_rsa" | "id_ed25519" | "id_ecdsa" | "id_dsa")
            && !matches!(ext, "rs" | "ts" | "tsx" | "js" | "jsx" | "py" | "go" | "java" | "kt" | "cs" | "c" | "cpp" | "h" | "rb" | "php" | "swift" | "md")
        || n.starts_with("service-account") && ext == "json"
}

#[derive(Clone, Debug, PartialEq)]
enum Content {
    Text(Arc<str>),
    /// A PDF or Office file whose text the window has not handed over yet.
    Pending,
    /// The window could not read it (damaged, locked or only pictures).
    Unreadable,
}

#[derive(Clone, Debug)]
struct Entry {
    size: u64,
    modified: Option<SystemTime>,
    document: bool,
    content: Content,
}

/// What a folder holds, for the window.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct Summary {
    pub path: String,
    pub name: String,
    /// Files Anvil can search.
    pub files: usize,
    /// PDF and Office files still to be read, as paths inside the folder.
    pub pending: Vec<String>,
    /// PDF and Office files that gave no text.
    pub unreadable: usize,
    /// Files left out because they usually hold keys or passwords.
    pub private: usize,
    /// The folder holds more than Anvil reads: only part of it is searched.
    pub limited: bool,
}

/// One file in an answer, and where in it: "lines 10-52", "page 3".
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Source {
    pub path: String,
    pub places: Vec<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Found {
    /// What the model is given.
    pub text: String,
    pub sources: Vec<Source>,
    pub files: usize,
    /// False when no part has a word of the question: `text` then only says what is there.
    pub matched: bool,
}

#[derive(Debug)]
pub struct Index {
    root: PathBuf,
    name: String,
    entries: BTreeMap<String, Entry>,
    private: usize,
    limited: bool,
}

/// The folder itself, resolved. A whole disk or a whole user account is refused: that is never
/// one project, and it would read far more than was meant.
fn check_root(path: &str, home: Option<&Path>, anvil_home: &Path) -> Result<PathBuf> {
    let root = std::fs::canonicalize(path).map_err(|_| Error::Invalid("this folder is not there any more, or cannot be opened".into()))?;
    if !root.is_dir() {
        return Err(Error::Invalid("choose a folder, not a file".into()));
    }
    let home = home.and_then(|h| std::fs::canonicalize(h).ok());
    if root.parent().is_none() || home.is_some_and(|h| h.starts_with(&root)) {
        return Err(Error::Invalid("this is a whole disk or your whole user folder. Choose one project or one folder of documents in it".into()));
    }
    if std::fs::canonicalize(anvil_home).is_ok_and(|a| root.starts_with(a)) {
        return Err(Error::Invalid("this is Anvil's own data folder. Choose another one".into()));
    }
    Ok(root)
}

impl Index {
    /// Read the folder. `before` is what was read of it last time: files that did not change are
    /// kept, with the document texts the window already gave.
    pub fn open(path: &str, anvil_home: &Path, before: Option<Index>) -> Result<Index> {
        Self::open_as(path, dirs::home_dir().as_deref(), anvil_home, before)
    }

    fn open_as(path: &str, home: Option<&Path>, anvil_home: &Path, before: Option<Index>) -> Result<Index> {
        let root = check_root(path, home, anvil_home)?;
        let mut old = before.filter(|b| b.root == root).map(|b| b.entries).unwrap_or_default();
        let name = root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "folder".into());
        let mut index = Index { root: root.clone(), name, entries: BTreeMap::new(), private: 0, limited: false };
        let anvil_home = std::fs::canonicalize(anvil_home).ok();
        let walk = ignore::WalkBuilder::new(&root)
            .follow_links(false)
            .require_git(false)
            .parents(false)
            .git_global(false)
            .sort_by_file_name(|a, b| a.cmp(b))
            .filter_entry(move |e| {
                let dir = e.file_type().is_some_and(|t| t.is_dir());
                !(dir && e.depth() > 0 && (GENERATED.contains(&e.file_name().to_string_lossy().as_ref()) || anvil_home.as_deref() == Some(e.path())))
            })
            .build();
        let (mut bytes, mut documents) = (0usize, 0usize);
        for (seen, entry) in walk.enumerate() {
            if seen >= MAX_WALK || index.entries.len() >= MAX_FILES || bytes >= MAX_TEXT {
                index.limited = true;
                break;
            }
            let Ok(entry) = entry else { continue };
            if !entry.file_type().is_some_and(|t| t.is_file()) {
                continue;
            }
            let file = entry.file_name().to_string_lossy().into_owned();
            if looks_private(&file) {
                index.private += 1;
                continue;
            }
            let lower = file.to_lowercase();
            let ext = lower.rsplit_once('.').map(|(_, e)| e).unwrap_or_default();
            if BINARY.contains(&ext) || LOCKS.contains(&lower.as_str()) || lower.contains(".min.") {
                continue;
            }
            let (Ok(meta), Ok(rel)) = (entry.metadata(), entry.path().strip_prefix(&root)) else { continue };
            let rel = rel.to_string_lossy().replace('\\', "/");
            let document = DOCUMENTS.contains(&ext);
            let (size, modified) = (meta.len(), meta.modified().ok());
            if size > if document { MAX_DOCUMENT } else { MAX_TEXT_FILE } {
                index.limited = true;
                continue;
            }
            if document {
                documents += 1;
                if documents > MAX_DOCUMENTS {
                    index.limited = true;
                    continue;
                }
            }
            let same = old.remove(&rel).filter(|o| o.size == size && o.modified == modified && modified.is_some());
            let content = match same {
                Some(o) => o.content,
                None if document => Content::Pending,
                None => match std::fs::read(entry.path()).ok().and_then(text_of) {
                    Some(t) => Content::Text(t.into()),
                    None => continue,
                },
            };
            if let Content::Text(t) = &content {
                bytes += t.len();
            }
            index.entries.insert(rel, Entry { size, modified, document, content });
        }
        Ok(index)
    }

    pub fn is_for(&self, path: &str) -> bool {
        std::fs::canonicalize(path).is_ok_and(|p| p == self.root)
    }

    pub fn summary(&self) -> Summary {
        let count = |f: fn(&Entry) -> bool| self.entries.values().filter(|e| f(e)).count();
        Summary {
            path: shown(&self.root),
            name: self.name.clone(),
            files: count(|e| e.content != Content::Unreadable),
            pending: self.entries.iter().filter(|(_, e)| e.content == Content::Pending).map(|(p, _)| p.clone()).collect(),
            unreadable: count(|e| e.content == Content::Unreadable),
            private: self.private,
            limited: self.limited,
        }
    }

    /// Where a PDF or Office file of the folder is. Only files the walk listed, and only while
    /// they are still inside the folder.
    pub fn document_path(&self, file: &str) -> Result<PathBuf> {
        let gone = || Error::Invalid(format!("{file} is not a document in this folder"));
        self.entries.get(file).filter(|e| e.document).ok_or_else(gone)?;
        let path = std::fs::canonicalize(self.root.join(file)).map_err(|_| gone())?;
        if !path.starts_with(&self.root) || std::fs::metadata(&path)?.len() > MAX_DOCUMENT {
            return Err(gone());
        }
        Ok(path)
    }

    /// The text the window found in a document; `None` when it could not be read.
    pub fn set_document(&mut self, file: &str, text: Option<String>) {
        if let Some(e) = self.entries.get_mut(file).filter(|e| e.document) {
            e.content = match text {
                Some(mut t) if !t.trim().is_empty() => {
                    let mut end = t.len().min(MAX_DOCUMENT_TEXT);
                    while !t.is_char_boundary(end) {
                        end -= 1;
                    }
                    t.truncate(end);
                    Content::Text(t.into())
                }
                _ => Content::Unreadable,
            };
        }
    }

    /// The parts that fit `question` best, at most about `chars` long. `before` is the question
    /// asked before it, whose words count less, so "and where is it used?" keeps its subject.
    /// `overview` adds what the folder holds and how its README starts.
    pub fn search(&self, question: &str, before: &str, chars: usize, overview: bool) -> Found {
        let files: Vec<(&str, &str)> = self
            .entries
            .iter()
            .filter_map(|(p, e)| match &e.content {
                Content::Text(t) => Some((p.as_str(), t.as_ref())),
                _ => None,
            })
            .collect();
        let head = format!("Parts of files from the folder \"{}\" on the user's computer, picked for this message. Name the file when you use one. Say so if the answer is not in them.", self.name);
        let mut room = chars.saturating_sub(head.len());
        let mut wanted: HashMap<String, f64> = HashMap::new();
        for (text, weight) in [(before, 0.35), (question, 1.0)] {
            for w in words(text) {
                if !STOP.contains(&w.as_str()) {
                    wanted.insert(w, weight);
                }
            }
        }
        let parts = self.rank(&files, &wanted);
        let matched = !parts.is_empty();
        let mut out = vec![head];
        if overview || !matched {
            let listing = self.listing((room / 5).min(2_000));
            room = room.saturating_sub(listing.len());
            out.push(listing);
        }

        let mut taken: BTreeMap<usize, Vec<Part>> = BTreeMap::new();
        let mut order: Vec<usize> = vec![];
        let best = parts.first().map_or(0.0, |p| p.score);
        for p in parts {
            let of_file = taken.entry(p.file).or_default();
            let cost = p.text.len() + if of_file.is_empty() { files[p.file].0.len() + 40 } else { 30 } + if p.page.as_deref().is_some_and(|p| p.starts_with("sheet ")) { COLUMNS } else { 0 };
            if p.score < best * 0.2 || of_file.len() >= 6 || cost > room {
                continue;
            }
            room -= cost;
            if of_file.is_empty() {
                order.push(p.file);
            }
            of_file.push(p);
        }
        // The README says what a project is, which no word of the question may.
        if overview || order.is_empty() {
            if let Some(i) = files.iter().position(|(p, _)| p.to_lowercase().starts_with("readme") && !p.contains('/')) {
                let first = chunks(files[i].1).into_iter().next();
                let have = taken.get(&i).is_some_and(|t| t.iter().any(|p| p.at == 0));
                if let Some(c) = first.filter(|c| !have && c.text.len() + 60 < room) {
                    let t = taken.entry(i).or_default();
                    if t.is_empty() {
                        order.push(i);
                    }
                    t.push(Part { file: i, at: 0, score: 0.0, first: c.first, last: c.last, page: c.page, text: c.text });
                }
            }
        }

        let mut sources = vec![];
        for i in order {
            let mut parts = taken.remove(&i).unwrap_or_default();
            parts.sort_by_key(|p| p.at);
            let mut joined: Vec<(usize, usize, Option<String>, String)> = vec![];
            let mut at = usize::MAX;
            for p in parts {
                match joined.last_mut() {
                    Some(last) if at.wrapping_add(1) == p.at && last.2.is_none() && p.page.is_none() => {
                        last.1 = p.last;
                        last.3.push('\n');
                        last.3.push_str(p.text);
                    }
                    _ => joined.push((p.first, p.last, p.page, p.text.to_string())),
                }
                at = p.at;
            }
            let mut places: Vec<String> = vec![];
            for (first, last, page, text) in joined {
                let place = page.unwrap_or_else(|| if first == last { format!("line {first}") } else { format!("lines {first}-{last}") });
                // Rows from the middle of a sheet say little without the names of their columns.
                let columns = (place.starts_with("sheet ") && !text.starts_with("[Sheet: ")).then(|| columns_of(files[i].1, first)).flatten().map(|c| format!("{c}\n")).unwrap_or_default();
                out.push(format!("--- {}, {place} ---\n{columns}{}", files[i].0, text.trim_end()));
                if !places.contains(&place) {
                    places.push(place);
                }
            }
            sources.push(Source { path: files[i].0.to_string(), places });
        }
        Found { text: out.join("\n\n"), sources, files: files.len(), matched }
    }

    /// Every part with a word of the question, best first (BM25, with the file's path as text).
    fn rank<'a>(&self, files: &[(&str, &'a str)], wanted: &HashMap<String, f64>) -> Vec<Part<'a>> {
        if wanted.is_empty() {
            return vec![];
        }
        let about_tests = ["test", "tests", "prueba"].iter().any(|w| wanted.contains_key(*w));
        struct Hit<'a> {
            part: Part<'a>,
            counts: HashMap<String, f64>,
            length: f64,
        }
        let (mut hits, mut total, mut length): (Vec<Hit>, f64, f64) = (vec![], 0.0, 0.0);
        let mut having: HashMap<String, f64> = HashMap::new();
        for (i, (path, text)) in files.iter().enumerate() {
            let in_path: HashSet<String> = words(path).into_iter().filter(|w| wanted.contains_key(w)).collect();
            for (at, c) in chunks(text).into_iter().enumerate() {
                let mut counts: HashMap<String, f64> = HashMap::new();
                let mut n = 0.0;
                each_word(c.text, |w| {
                    n += 1.0;
                    if wanted.contains_key(w) {
                        *counts.entry(w.to_string()).or_default() += 1.0;
                    }
                });
                total += 1.0;
                length += n;
                for w in &in_path {
                    *counts.entry(w.clone()).or_default() += 3.0;
                }
                if counts.is_empty() {
                    continue;
                }
                for w in counts.keys() {
                    *having.entry(w.clone()).or_default() += 1.0;
                }
                hits.push(Hit { part: Part { file: i, at, score: 0.0, first: c.first, last: c.last, page: c.page, text: c.text }, counts, length: n });
            }
        }
        let average = (length / total.max(1.0)).max(1.0);
        let weight = |w: &str| {
            let n = having.get(w).copied().unwrap_or_default();
            wanted[w] * (1.0 + (total - n + 0.5) / (n + 0.5)).ln()
        };
        let mut out: Vec<Part> = hits
            .into_iter()
            .map(|h| {
                let mut p = h.part;
                let sum: f64 = h.counts.iter().map(|(w, n)| weight(w) * n * 2.2 / (n + 1.2 * (0.25 + 0.75 * h.length / average))).sum();
                p.score = sum * kind_of(files[p.file].0, about_tests);
                p
            })
            .collect();
        // A file with several good parts is more likely about the question than one with a lucky line.
        let mut of_file: HashMap<usize, Vec<f64>> = HashMap::new();
        for p in &out {
            of_file.entry(p.file).or_default().push(p.score);
        }
        for scores in of_file.values_mut() {
            scores.sort_by(|a, b| b.total_cmp(a));
            scores.truncate(4);
        }
        for p in &mut out {
            let scores = &of_file[&p.file];
            if p.score >= scores[0] * 0.6 {
                p.score += (scores.iter().sum::<f64>() - p.score).max(0.0) / 6.0;
            }
        }
        out.sort_by(|a, b| b.score.total_cmp(&a.score).then(a.file.cmp(&b.file)).then(a.at.cmp(&b.at)));
        out
    }

    /// What is in the folder: the files at its top, then each folder with its number of files.
    fn listing(&self, chars: usize) -> String {
        let mut top: Vec<String> = vec![];
        let mut dirs: BTreeMap<String, usize> = BTreeMap::new();
        let files: Vec<&String> = self.entries.iter().filter(|(_, e)| matches!(e.content, Content::Text(_))).map(|(p, _)| p).collect();
        for p in &files {
            match p.rsplit_once('/') {
                None => top.push(p.to_string()),
                Some((dir, _)) => {
                    let short: Vec<&str> = dir.split('/').take(2).collect();
                    *dirs.entry(short.join("/")).or_default() += 1;
                }
            }
        }
        let mut s = format!("The folder has {} files Anvil can search:", files.len());
        for line in top.into_iter().chain(dirs.into_iter().map(|(d, n)| format!("{d}/ ({n})"))) {
            if s.len() + line.len() + 8 > chars {
                s.push_str("\n- ...");
                break;
            }
            s.push_str("\n- ");
            s.push_str(&line);
        }
        s
    }
}

/// Windows writes resolved paths as `\\?\C:\...`, which nobody recognises.
fn shown(p: &Path) -> String {
    let s = p.display().to_string();
    match s.strip_prefix(r"\\?\UNC\") {
        Some(share) => format!(r"\\{share}"),
        None => s.strip_prefix(r"\\?\").map(str::to_string).unwrap_or(s),
    }
}

/// A file's bytes as text; `None` for binary files and for generated ones (very long lines).
fn text_of(bytes: Vec<u8>) -> Option<String> {
    let wide = |big: bool| {
        let units: Vec<u16> = bytes[2..].chunks_exact(2).map(|c| if big { u16::from_be_bytes([c[0], c[1]]) } else { u16::from_le_bytes([c[0], c[1]]) }).collect();
        String::from_utf16_lossy(&units)
    };
    let text = if bytes.starts_with(&[0xff, 0xfe]) {
        wide(false)
    } else if bytes.starts_with(&[0xfe, 0xff]) {
        wide(true)
    } else if bytes.iter().take(8192).any(|b| *b == 0) {
        return None;
    } else {
        match String::from_utf8(bytes) {
            Ok(s) => s,
            // Older Windows text files: one byte per character.
            Err(e) => e.into_bytes().into_iter().map(char::from).collect(),
        }
    };
    let text = text.trim_start_matches('\u{feff}').replace("\r\n", "\n");
    let lines = text.lines().count().max(1);
    (!text.trim().is_empty() && !(text.len() > 20_000 && text.len() / lines > 1_000)).then_some(text)
}

#[derive(Debug)]
struct Chunk<'a> {
    first: usize,
    last: usize,
    page: Option<String>,
    text: &'a str,
}

#[derive(Debug)]
struct Part<'a> {
    file: usize,
    at: usize,
    score: f64,
    first: usize,
    last: usize,
    page: Option<String>,
    text: &'a str,
}

const SOFT: usize = 1_000;
const HARD: usize = 1_800;

/// "[Page 3]", "[Slide 3]" and "[Sheet: Prices]" are the lines `src/lib/documents.ts` puts before
/// each page of a document.
fn page_of(line: &str) -> Option<String> {
    if let Some(name) = line.strip_prefix("[Sheet: ").and_then(|l| l.strip_suffix(']')) {
        return Some(format!("sheet {name}"));
    }
    let (word, n) = line.strip_prefix('[')?.strip_suffix(']')?.split_once(' ')?;
    (matches!(word, "Page" | "Slide") && !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit())).then(|| format!("{} {n}", word.to_lowercase()))
}

/// Most bytes of a sheet's column names repeated before rows from further down.
const COLUMNS: usize = 300;

/// The row that names the columns of the sheet that line `first` is in: the one with most cells
/// among its first ten. Titles above a table fill fewer.
fn columns_of(text: &str, first: usize) -> Option<&str> {
    let lines: Vec<&str> = text.lines().take(first).collect();
    let top = lines.iter().rposition(|l| l.starts_with("[Sheet: ") && page_of(l).is_some())?;
    let cells = |l: &str| l.split('\t').filter(|c| !c.is_empty()).count();
    let row = lines[top + 1..].iter().take(10).rev().max_by_key(|l| cells(l))?;
    (cells(row) > 1).then(|| &row[..row.floor_char_boundary(COLUMNS)])
}

/// A text in parts of about `SOFT` characters that end at an empty line, and never pass `HARD`
/// unless one line does. A document's parts never cross a page.
fn chunks(text: &str) -> Vec<Chunk<'_>> {
    let mut out = vec![];
    let mut page: Option<String> = None;
    let (mut from, mut first, mut at, mut line_no) = (0usize, 1usize, 0usize, 0usize);
    let mut push = |a: usize, b: usize, first: usize, last: usize, page: &Option<String>| {
        if !text[a..b].trim().is_empty() {
            out.push(Chunk { first, last, page: page.clone(), text: text[a..b].trim_end_matches('\n') });
        }
    };
    for line in text.split_inclusive('\n') {
        line_no += 1;
        let bare = line.trim_end();
        let new_page = page_of(bare);
        let size = at - from;
        if size > 0 && (new_page.is_some() || size + line.len() > HARD || (size >= SOFT && bare.is_empty())) {
            push(from, at, first, line_no - 1, &page);
            (from, first) = (at, line_no);
        }
        if new_page.is_some() {
            page = new_page;
        }
        at += line.len();
        // One line longer than a part: cut it where a word ends.
        while at - from > HARD {
            let mut cut = from + HARD;
            while !text.is_char_boundary(cut) {
                cut -= 1;
            }
            cut = text[from..cut].rfind(' ').filter(|i| *i > 0).map_or(cut, |i| from + i + 1);
            push(from, cut, first, line_no, &page);
            (from, first) = (cut, line_no);
        }
    }
    push(from, at, first, line_no.max(1), &page);
    out
}

/// Words too common in a question to say anything, in English and Spanish, as `each_word` gives them.
const STOP: &[&str] = &[
    "the", "and", "for", "are", "is", "it", "in", "of", "on", "to", "do", "does", "did", "how", "what", "where", "when", "which", "who", "why", "can", "could", "would", "should", "this", "that",
    "these", "those", "with", "from", "have", "has", "was", "were", "be", "by", "an", "or", "as", "at", "me", "my", "you", "your", "we", "our", "its", "there", "about", "tell", "please", "show",
    "explai", "find", "any", "all", "not", "file", "files", "folder", "projec", "el", "la", "los", "las", "un", "una", "de", "del", "en", "es", "son", "que", "como", "donde", "cuando", "cual",
    "quien", "por", "para", "con", "sin", "se", "su", "sus", "lo", "le", "mi", "tu", "al", "esta", "este", "esto", "estos", "estas", "hay", "tiene", "hace", "dime", "sobre", "archiv", "carpet",
    "happen", "kind", "kinds", "work", "works", "use", "used", "uses", "need", "needed", "get", "gets", "then", "than", "if", "will", "am", "so", "into",
    "proyec", "favor", "puedes", "puede", "muestr", "explic",
];

/// Tests and tables of data repeat a project's words without explaining them, so they count for less.
fn kind_of(path: &str, about_tests: bool) -> f64 {
    let path = path.to_lowercase();
    let name = path.rsplit('/').next().unwrap_or(&path);
    let test = name.contains(".test.") || name.contains(".spec.") || name.starts_with("test_") || name.contains("_test.") || path.split('/').rev().skip(1).any(|d| matches!(d, "test" | "tests" | "__tests__" | "fixtures"));
    let data = matches!(name.rsplit('.').next(), Some("json" | "csv" | "tsv" | "xml" | "jsonl" | "svg"));
    if data {
        0.6
    } else if test && !about_tests {
        0.7
    } else {
        1.0
    }
}

/// Letters without their accent, for the languages people here are likely to write in.
fn plain(c: char) -> char {
    match c {
        'á' | 'à' | 'â' | 'ä' | 'ã' | 'å' => 'a',
        'é' | 'è' | 'ê' | 'ë' => 'e',
        'í' | 'ì' | 'î' | 'ï' => 'i',
        'ó' | 'ò' | 'ô' | 'ö' | 'õ' => 'o',
        'ú' | 'ù' | 'û' | 'ü' => 'u',
        'ñ' => 'n',
        'ç' => 'c',
        _ => c,
    }
}

/// The words of a text to match on: lower case, no accents, and only the start of long ones, so
/// "payments" finds "payment". `readFolderText` and `read_folder_text` give their three words and,
/// so an exact name wins, all of them joined.
fn each_word(text: &str, mut f: impl FnMut(&str)) {
    fn give(word: &mut String, f: &mut impl FnMut(&str)) {
        if word.chars().nth(1).is_some() || word.chars().any(|c| c.is_ascii_digit()) {
            let cut = word.char_indices().nth(6).map_or(word.len(), |(i, _)| i);
            f(&word[..cut]);
        }
        word.clear();
    }
    // `whole` starts with "=", so a joined name is never taken for one of its words.
    let (mut word, mut whole) = (String::new(), String::from("="));
    let (mut pieces, mut lower_before) = (0, false);
    for c in text.chars().chain(std::iter::once(' ')) {
        if c.is_alphanumeric() {
            if c.is_uppercase() && lower_before && !word.is_empty() {
                give(&mut word, &mut f);
                pieces += 1;
            }
            lower_before = !c.is_uppercase();
            for l in c.to_lowercase() {
                word.push(plain(l));
                whole.push(plain(l));
            }
            continue;
        }
        lower_before = false;
        if !word.is_empty() {
            give(&mut word, &mut f);
            pieces += 1;
        }
        if c == '_' {
            continue;
        }
        if pieces > 1 {
            f(&whole);
        }
        whole.truncate(1);
        pieces = 0;
    }
}

fn words(text: &str) -> Vec<String> {
    let mut out = vec![];
    each_word(text, |w| out.push(w.to_string()));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(files: &[(&str, &str)]) -> (tempfile::TempDir, PathBuf) {
        let t = tempfile::tempdir().unwrap();
        let root = t.path().join("shop");
        for (p, text) in files {
            let path = root.join(p);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        (t, root)
    }

    fn open(root: &Path, before: Option<Index>) -> Index {
        Index::open_as(root.to_str().unwrap(), None, &root.join("no-anvil-here"), before).unwrap()
    }

    fn names(i: &Index) -> Vec<&str> {
        i.entries.keys().map(String::as_str).collect()
    }

    fn shop() -> (tempfile::TempDir, PathBuf) {
        folder(&[
            ("README.md", "# Shop\n\nSells tea online.\n"),
            ("src/payments.rs", "/// Charge a card.\npub fn charge_card(amount: u32) -> bool {\n    amount > 0\n}\n"),
            ("src/stock.rs", "/// Count the boxes left.\npub fn count_boxes() -> u32 {\n    3\n}\n"),
            ("src/main.rs", "fn main() {\n    stock::count_boxes();\n}\n"),
        ])
    }

    #[test]
    fn reads_what_people_wrote_and_nothing_else() {
        let (_t, root) = folder(&[
            ("a.md", "hello"),
            ("notes/b.txt", "world"),
            (".git/config", "x"),
            (".env", "KEY=1"),
            ("prod.env", "KEY=1"),
            ("server.pem", "x"),
            ("credentials.json", "{}"),
            ("secrets.rs", "// code about secrets"),
            ("node_modules/x/index.js", "x"),
            ("ignored/c.txt", "x"),
            (".gitignore", "ignored/\n"),
            ("Cargo.lock", "x"),
            ("app.min.js", "x"),
            ("photo.png", "x"),
            ("data.txt", "a\0b"),
            ("empty.txt", "  "),
        ]);
        let i = open(&root, None);
        assert_eq!(names(&i), ["a.md", "notes/b.txt", "secrets.rs"]);
        let s = i.summary();
        assert_eq!((s.name.as_str(), s.files, s.private, s.limited), ("shop", 3, 3, false));
    }

    #[cfg(unix)]
    #[test]
    fn links_out_of_the_folder_are_not_followed() {
        let (t, root) = folder(&[("a.md", "hello")]);
        std::fs::write(t.path().join("outside.txt"), "private").unwrap();
        std::fs::write(t.path().join("outside.pdf"), "private").unwrap();
        std::os::unix::fs::symlink(t.path().join("outside.txt"), root.join("link.txt")).unwrap();
        std::os::unix::fs::symlink(t.path(), root.join("up")).unwrap();
        assert_eq!(names(&open(&root, None)), ["a.md"]);

        // A document swapped for a link after the walk is refused when it is read.
        std::fs::write(root.join("d.pdf"), "x").unwrap();
        let i = open(&root, None);
        assert!(i.document_path("d.pdf").is_ok());
        std::fs::remove_file(root.join("d.pdf")).unwrap();
        std::os::unix::fs::symlink(t.path().join("outside.pdf"), root.join("d.pdf")).unwrap();
        assert!(i.document_path("d.pdf").is_err());
        assert!(i.document_path("../outside.pdf").is_err());
        assert!(i.document_path("a.md").is_err());
    }

    #[test]
    fn a_disk_an_account_and_anvils_own_folder_are_refused() {
        let t = tempfile::tempdir().unwrap();
        let home = t.path().join("home/ana");
        let anvil = home.join("Anvil");
        std::fs::create_dir_all(anvil.join("chats")).unwrap();
        std::fs::create_dir_all(home.join("work")).unwrap();
        std::fs::write(anvil.join("chats/a.json"), "{}").unwrap();
        let try_open = |p: &Path| Index::open_as(p.to_str().unwrap(), Some(&home), &anvil, None);
        assert!(try_open(&home).is_err());
        assert!(try_open(home.parent().unwrap()).is_err());
        assert!(try_open(t.path().ancestors().last().unwrap()).is_err());
        assert!(try_open(&anvil).is_err());
        assert!(try_open(&anvil.join("chats")).is_err());
        assert!(try_open(&anvil.join("chats/a.json")).is_err());
        assert!(try_open(&home.join("gone")).is_err());
        assert!(try_open(&home.join("work")).is_ok());
        // Anvil's folder inside the chosen one is left out.
        let i = Index::open_as(home.to_str().unwrap(), None, &anvil, None).unwrap();
        assert!(i.entries.is_empty());
    }

    #[test]
    fn finds_the_part_a_question_is_about() {
        let (_t, root) = shop();
        let i = open(&root, None);
        let f = i.search("How are payments charged?", "", 4_000, false);
        assert!(f.matched);
        assert_eq!(f.sources[0].path, "src/payments.rs");
        assert!(f.text.contains("--- src/payments.rs, lines 1-4 ---"), "{}", f.text);
        assert!(!f.text.contains("count_boxes"));
        // By the exact name, and in a language with accents.
        assert_eq!(i.search("where is count_boxes used", "", 4_000, false).sources.len(), 2);
        assert_eq!(i.search("what does countBoxes do", "", 4_000, false).sources.len(), 2);
    }

    #[test]
    fn a_file_about_the_question_beats_a_test_or_data_that_repeats_it() {
        let (_t, root) = folder(&[
            ("docs/refunds.md", "# Refunds\n\nA refund goes back to the card within five days.\n"),
            ("src/refunds.test.ts", "refund(card);\nrefund(card);\nrefund(card);\n"),
            ("data/orders.json", "{\"refund\": \"card\", \"card\": \"refund\"}\n"),
        ]);
        let i = open(&root, None);
        assert_eq!(i.search("how does a refund reach the card?", "", 4_000, false).sources[0].path, "docs/refunds.md");
        assert_eq!(i.search("which test covers a refund to the card?", "", 4_000, false).sources[0].path, "src/refunds.test.ts");
    }

    #[test]
    fn a_follow_up_keeps_the_subject() {
        let (_t, root) = shop();
        let i = open(&root, None);
        assert!(!i.search("and where is it?", "", 4_000, false).matched);
        assert_eq!(i.search("and where is it?", "how do we count the boxes", 4_000, false).sources[0].path, "src/stock.rs");
    }

    #[test]
    fn no_match_says_what_is_there() {
        let (_t, root) = shop();
        let f = open(&root, None).search("zebra", "", 4_000, false);
        assert!(!f.matched);
        assert!(f.text.contains("The folder has 4 files"), "{}", f.text);
        assert!(f.text.contains("- src/ (3)"));
        assert!(f.text.contains("Sells tea online."));
        assert_eq!(f.sources.len(), 1);
    }

    #[test]
    fn stays_in_the_room_it_has() {
        let long = (0..4_000).map(|n| format!("tea box number {n}\n{}", if n % 9 == 0 { "\n" } else { "" })).collect::<String>();
        let files: Vec<(String, &str)> = (0..20).map(|n| (format!("f{n}.txt"), long.as_str())).collect();
        let (_t, root) = folder(&files.iter().map(|(a, b)| (a.as_str(), *b)).collect::<Vec<_>>());
        let i = open(&root, None);
        for chars in [600, 3_000, 12_000, 24_000] {
            for overview in [true, false] {
                let f = i.search("tea box 37", "", chars, overview);
                assert!(f.text.len() <= chars + 200, "{} of {chars}", f.text.len());
            }
        }
        assert!(i.search("tea box", "", 12_000, false).sources.len() > 1, "not all from one file");
    }

    #[test]
    fn parts_cover_the_text_once_and_keep_pages() {
        let text = format!("[Page 1]\none ñandú\n\n[Page 2]\n{}\n[Page x]\n", "palabra ".repeat(700));
        let c = chunks(&text);
        assert_eq!(c[0].page.as_deref(), Some("page 1"));
        assert!(c[1..].iter().all(|c| c.page.as_deref() == Some("page 2")));
        assert!(c.iter().all(|c| c.text.len() <= HARD));
        assert_eq!(c.iter().map(|c| c.text.split_whitespace().count()).sum::<usize>(), text.split_whitespace().count());
        let code = (1..=300).map(|n| format!("line {n}\n")).collect::<String>();
        let c = chunks(&code);
        assert_eq!((c[0].first, c.last().unwrap().last), (1, 300));
        assert!(c.windows(2).all(|w| w[0].last + 1 == w[1].first));
        assert!(chunks("").is_empty());
    }

    #[test]
    fn documents_wait_for_the_window_and_are_kept() {
        let (_t, root) = folder(&[("contract.pdf", "%PDF"), ("locked.docx", "PK"), ("a.md", "x")]);
        let mut i = open(&root, None);
        assert_eq!(i.summary().pending, ["contract.pdf", "locked.docx"]);
        i.set_document("contract.pdf", Some("[Page 1]\nIntro\n\n[Page 2]\nThe rent is due on the fifth.".into()));
        i.set_document("locked.docx", None);
        i.set_document("a.md", Some("not a document".into()));
        let f = i.search("when is the rent due", "", 3_000, false);
        assert_eq!(f.sources, [Source { path: "contract.pdf".into(), places: vec!["page 2".into()] }]);
        // Read again: only what changed is asked for.
        std::fs::write(root.join("locked.docx"), "PK changed").unwrap();
        std::fs::write(root.join("a.md"), "changed text").unwrap();
        let i = open(&root, Some(i));
        assert_eq!(i.summary().pending, ["locked.docx"]);
        assert!(i.search("changed", "", 3_000, false).matched);
    }

    #[test]
    fn rows_of_a_sheet_come_with_its_columns() {
        let (_t, root) = folder(&[("prices.xlsx", "PK")]);
        let mut i = open(&root, None);
        assert_eq!(i.summary().pending, ["prices.xlsx"]);
        let rows: String = (1..=400).map(|n| format!("item {n}\t{}\n", if n == 300 { "zafiro".into() } else { format!("{n}.5") })).collect();
        i.set_document("prices.xlsx", Some(format!("[Sheet: Notes]\nnothing\n\n[Sheet: Prices 2026]\nOur prices\nProduct\tCost\n{rows}")));
        let f = i.search("zafiro", "", 3_000, false);
        assert_eq!(f.sources, [Source { path: "prices.xlsx".into(), places: vec!["sheet Prices 2026".into()] }]);
        assert!(f.text.contains("--- prices.xlsx, sheet Prices 2026 ---\nProduct\tCost\nitem "), "{}", f.text);
    }

    #[test]
    fn odd_encodings_are_read_and_generated_text_is_not() {
        let wide: Vec<u8> = [0xff, 0xfe].into_iter().chain("té\r\n".encode_utf16().flat_map(u16::to_le_bytes)).collect();
        assert_eq!(text_of(wide).as_deref(), Some("té\n"));
        assert_eq!(text_of(vec![b'a', 0xf1, b'o']).as_deref(), Some("año"));
        assert_eq!(text_of("x".repeat(30_000).into_bytes()), None);
    }

    #[test]
    fn words_match_across_styles() {
        assert_eq!(words("readFolder"), ["read", "folder", "=readfolder"]);
        assert_eq!(words("read_folder"), ["read", "folder", "=readfolder"]);
        assert_eq!(words("Canción, pagos!"), ["cancio", "pagos"]);
        assert_eq!(words("a b2 __x__"), ["b2"]);
    }
}
