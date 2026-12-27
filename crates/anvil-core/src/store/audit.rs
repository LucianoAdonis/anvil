//! Read-only inventory of local user records. This deliberately avoids Store::open and
//! Store::settings, which can create directories or repair settings. Only counts leave here.
use super::{BenchResult, Profile, check_name, parse_settings, strip_bom};
use crate::{bench::RESULT_SCHEMA, chats};
use serde::Serialize;
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    io::{ErrorKind, Read},
    path::Path,
};

const MAX_FILE: u64 = 32 * 1024 * 1024;
const MAX_ENTRIES: usize = 20_000;
const MAX_TOTAL: u64 = 512 * 1024 * 1024;

#[derive(Debug, Default, Serialize)]
pub struct Audit {
    pub home: Section,
    pub settings: Section,
    pub backup: Section,
    pub profiles: Section,
    pub results: Section,
    pub library: Section,
    pub chats: Section,
}

#[derive(Debug, Default, Serialize)]
pub struct Section {
    pub files: usize,
    pub bytes: u64,
    pub readable: usize,
    pub issues: BTreeMap<Issue, usize>,
}

#[derive(Debug, Serialize, Copy, Clone, Ord, PartialOrd, Eq, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Issue {
    Unavailable,
    Skipped,
    Limit,
    Invalid,
    Unsupported,
    WrongFile,
    Duplicate,
    UnresolvedBaseline,
    Cycle,
    UnresolvedFolder,
}

impl Audit {
    pub fn sections(&self) -> [(&'static str, &Section); 7] {
        [
            ("Data folder", &self.home),
            ("Settings", &self.settings),
            ("Settings backup", &self.backup),
            ("Profiles", &self.profiles),
            ("Results", &self.results),
            ("Chat library", &self.library),
            ("Chats", &self.chats),
        ]
    }

    pub fn needs_review(&self) -> bool {
        self.sections().iter().any(|(_, s)| !s.issues.is_empty())
    }
}

fn linked(m: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if m.file_attributes() & 0x400 != 0 {
            return true;
        } // reparse point
    }
    m.file_type().is_symlink()
}

impl Section {
    fn flag(&mut self, issue: Issue) {
        *self.issues.entry(issue).or_default() += 1;
    }

    fn directory(&mut self, path: &Path, optional: bool) -> bool {
        match fs::symlink_metadata(path) {
            Ok(m) if !linked(&m) && m.is_dir() => return true,
            Ok(_) => self.flag(Issue::Skipped),
            Err(e) if optional && e.kind() == ErrorKind::NotFound => (),
            Err(_) => self.flag(Issue::Unavailable),
        }
        false
    }

    fn read(&mut self, p: &Path, budget: &mut u64, optional: bool) -> Option<String> {
        let m = match fs::symlink_metadata(p) {
            Ok(m) => m,
            Err(e) if optional && e.kind() == ErrorKind::NotFound => return None,
            Err(_) => {
                self.flag(Issue::Unavailable);
                return None;
            }
        };
        if linked(&m) || !m.is_file() {
            self.flag(Issue::Skipped);
            return None;
        }
        self.files += 1;
        self.bytes = self.bytes.saturating_add(m.len());
        let limit = MAX_FILE.min(*budget);
        if m.len() > limit {
            self.flag(Issue::Limit);
            return None;
        }
        let mut bytes = vec![];
        let read = fs::File::open(p).and_then(|f| f.take(limit + 1).read_to_end(&mut bytes));
        *budget = budget.saturating_sub(bytes.len() as u64);
        if read.is_err() {
            self.flag(Issue::Unavailable);
            return None;
        }
        if bytes.len() as u64 > limit {
            self.flag(Issue::Limit);
            return None;
        }
        String::from_utf8(bytes)
            .map_err(|_| self.flag(Issue::Invalid))
            .ok()
    }

    fn scan(
        &mut self,
        dir: &Path,
        extension: &str,
        budget: &mut u64,
        mut check: impl FnMut(&Path, &str, &mut Section) -> Result<(), Issue>,
    ) {
        let Ok(entries) = fs::read_dir(dir) else {
            self.flag(Issue::Unavailable);
            return;
        };
        for (index, entry) in entries.enumerate() {
            if index >= MAX_ENTRIES {
                self.flag(Issue::Limit);
                break;
            }
            let Ok(entry) = entry else {
                self.flag(Issue::Unavailable);
                continue;
            };
            let path = entry.path();
            if path.extension().and_then(|ext| ext.to_str()) != Some(extension) {
                continue;
            }
            // The chat loader reserves all underscore-prefixed metadata, including presets.
            if dir.ends_with(chats::DIR) && entry.file_name().to_string_lossy().starts_with('_') {
                continue;
            }
            let Some(text) = self.read(&path, budget, false) else {
                continue;
            };
            match check(&path, &text, self) {
                Ok(()) => self.readable += 1,
                Err(issue) => self.flag(issue),
            }
        }
    }
}

fn named(path: &Path, id: &str) -> Result<(), Issue> {
    if path.file_stem().and_then(|n| n.to_str()) != Some(id) {
        return Err(Issue::WrongFile);
    }
    Ok(())
}

/// Each saved result has at most one parent. Walk each edge once and count only members
/// of cycles. A later descendant of a cycle is not itself a member.
fn lineage(results: &mut Section, links: &HashMap<String, Option<String>>) {
    let mut seen = HashSet::new();
    for start in links.keys() {
        if seen.contains(start) {
            continue;
        }
        let mut chain = HashMap::new();
        let mut at = start;
        loop {
            if let Some(index) = chain.get(at) {
                *results.issues.entry(Issue::Cycle).or_default() += chain.len() - *index;
                break;
            }
            if !seen.insert(at) {
                break;
            }
            chain.insert(at, chain.len());
            let Some(Some(next)) = links.get(at) else {
                break;
            };
            if !links.contains_key(next) {
                results.flag(Issue::UnresolvedBaseline);
                break;
            }
            at = next;
        }
    }
}

/// Scan the application data root on demand. Missing optional files are normal.
/// Limits and skipped entries make the report partial and the gate fail.
pub fn audit(root: &Path) -> Audit {
    let mut a = Audit::default();
    if !a.home.directory(root, false) {
        return a;
    }
    let mut budget = MAX_TOTAL;
    for (name, section) in [
        ("settings.json", &mut a.settings),
        ("settings.json.bak", &mut a.backup),
    ] {
        if let Some(text) = section.read(&root.join(name), &mut budget, true) {
            if parse_settings(&text).is_ok() {
                section.readable += 1;
            } else {
                section.flag(Issue::Invalid);
            }
        }
    }
    let mut names = HashSet::new();
    let profiles = root.join("profiles");
    if a.profiles.directory(&profiles, true) {
        a.profiles
            .scan(&profiles, "toml", &mut budget, |path, text, section| {
                let profile = Profile::from_toml(text).map_err(|_| Issue::Invalid)?;
                if !profile.validate().is_empty() {
                    return Err(Issue::Invalid);
                }
                if !names.insert(profile.name.to_ascii_lowercase()) {
                    section.flag(Issue::Duplicate);
                }
                named(path, &profile.name)
            });
    }
    let mut links = HashMap::new();
    let results = root.join("results");
    if a.results.directory(&results, true) {
        a.results
            .scan(&results, "json", &mut budget, |path, text, _| {
                let r: BenchResult =
                    serde_json::from_str(strip_bom(text)).map_err(|_| Issue::Invalid)?;
                if r.schema != RESULT_SCHEMA {
                    return Err(Issue::Unsupported);
                }
                check_name(&r.id).map_err(|_| Issue::Invalid)?;
                named(path, &r.id)?;
                if let Some(parent) = &r.repeat_of {
                    if parent.len() > 1024 || check_name(parent).is_err() {
                        return Err(Issue::Invalid);
                    }
                }
                links.insert(r.id, r.repeat_of);
                Ok(())
            });
        lineage(&mut a.results, &links);
    }
    let dir = chats::dir(root);
    if a.chats.directory(&dir, true) {
        let mut folders = HashSet::new();
        if let Some(text) = a
            .library
            .read(&dir.join(chats::LIBRARY_FILE), &mut budget, true)
        {
            match serde_json::from_str::<chats::Library>(&text) {
                Ok(lib) => {
                    a.library.readable += 1;
                    if chats::validate_avatars(&lib.avatars).is_err()
                        || lib.folders.len() > chats::MAX_FOLDERS
                        || lib.memories.len() > chats::MAX_MEMORIES
                    {
                        a.library.flag(Issue::Invalid);
                    }
                    let mut checked = chats::Library::default();
                    for f in lib.folders {
                        if !chats::valid_id(&f.id)
                            || chats::upsert_folder(&mut checked, f.clone(), "").is_err()
                        {
                            a.library.flag(Issue::Invalid);
                        } else if !folders.insert(f.id) {
                            a.library.flag(Issue::Duplicate);
                        }
                    }
                    let mut memory_ids = HashSet::new();
                    for mut m in lib.memories {
                        if m.folder_id.as_ref().is_some_and(|id| !folders.contains(id)) {
                            a.library.flag(Issue::UnresolvedFolder);
                            // Validate its text and ID independently of the broken link.
                            m.folder_id = None;
                        }
                        if !chats::valid_id(&m.id) {
                            a.library.flag(Issue::Invalid);
                            continue;
                        }
                        if !memory_ids.insert(m.id.clone()) {
                            a.library.flag(Issue::Duplicate);
                        }
                        if chats::upsert_memory(&mut checked, m, "").is_err() {
                            a.library.flag(Issue::Invalid);
                        }
                    }
                }
                Err(_) => a.library.flag(Issue::Invalid),
            }
        }
        let known = a.library.readable > 0 || a.library.issues.is_empty();
        a.chats
            .scan(&dir, "json", &mut budget, |path, text, section| {
                let chat: chats::Chat = serde_json::from_str(text).map_err(|_| Issue::Invalid)?;
                chats::validate(&chat).map_err(|_| Issue::Invalid)?;
                named(path, &chat.id)?;
                if known && chat.folder_id.is_some_and(|id| !folders.contains(&id)) {
                    section.flag(Issue::UnresolvedFolder);
                }
                Ok(())
            });
    }
    a
}

#[cfg(test)]
mod tests;
