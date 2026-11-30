//! Skills: reusable prompts with the tools they need, one Markdown file each in
//! `<Anvil home>/skills/`. The file is plain text the user can edit:
//!
//! ```text
//! ---
//! name: Research a topic with sources
//! description: Search, read the best pages, answer with links.
//! tools: searxng|duckduckgo|brave-search, fetch|markitdown
//! ---
//! The prompt...
//! ```
//!
//! `tools` lists catalog server ids; `a|b` means either one will do. Anvil writes the built-in
//! skills once, when the folder does not exist yet; after that the files are the user's.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::{Error, Result};

pub const DIR_NAME: &str = "skills";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Skill {
    /// File name without `.md`.
    pub id: String,
    pub name: String,
    pub description: String,
    /// Each entry is one requirement; alternatives are joined with `|`.
    pub tools: Vec<String>,
    pub prompt: String,
}

impl Skill {
    /// Requirements no enabled server satisfies.
    pub fn missing(&self, enabled: &[String]) -> Vec<String> {
        self.tools.iter().filter(|req| !req.split('|').any(|alt| enabled.iter().any(|e| e == alt.trim()))).cloned().collect()
    }

    /// Server ids to start for this skill: the first enabled alternative of each requirement.
    pub fn servers(&self, enabled: &[String]) -> Vec<String> {
        let mut out: Vec<String> = vec![];
        for req in &self.tools {
            if let Some(alt) = req.split('|').map(str::trim).find(|a| enabled.iter().any(|e| e == a)) {
                if !out.iter().any(|o| o == alt) {
                    out.push(alt.to_string());
                }
            }
        }
        out
    }
}

pub fn dir(root: &Path) -> PathBuf {
    root.join(DIR_NAME)
}

pub fn parse(id: &str, text: &str) -> Result<Skill> {
    let text = text.replace("\r\n", "\n");
    let rest = text.strip_prefix("---\n").ok_or_else(|| Error::Parse(format!("skill {id}: missing the --- header")))?;
    let end = rest.find("\n---").ok_or_else(|| Error::Parse(format!("skill {id}: the header is not closed with ---")))?;
    let (head, body) = (&rest[..end], &rest[end + 4..]);
    let mut name = String::new();
    let mut description = String::new();
    let mut tools = vec![];
    for line in head.lines() {
        let Some((k, v)) = line.split_once(':') else { continue };
        let v = v.trim().to_string();
        match k.trim() {
            "name" => name = v,
            "description" => description = v,
            "tools" => tools = v.split(',').map(|t| t.trim().to_string()).filter(|t| !t.is_empty()).collect(),
            _ => {}
        }
    }
    if name.is_empty() {
        return Err(Error::Parse(format!("skill {id}: no name")));
    }
    Ok(Skill { id: id.into(), name, description, tools, prompt: body.trim_start_matches('\n').trim_end().to_string() })
}

pub fn render(s: &Skill) -> String {
    let one = |v: &str| v.replace(['\n', '\r'], " ");
    format!("---\nname: {}\ndescription: {}\ntools: {}\n---\n{}\n", one(&s.name), one(&s.description), s.tools.join(", "), s.prompt.trim_end())
}

/// A file-safe id from a name.
pub fn slug(name: &str) -> String {
    let mut out = String::new();
    for c in name.trim().to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    out.trim_matches('-').chars().take(60).collect()
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Every skill in the folder (writing the built-in ones first if the folder is new). Files that do
/// not parse are skipped and named in the second list.
pub fn list(root: &Path) -> Result<(Vec<Skill>, Vec<String>)> {
    let d = dir(root);
    if !d.exists() {
        std::fs::create_dir_all(&d)?;
        for s in builtin() {
            std::fs::write(d.join(format!("{}.md", s.id)), render(&s))?;
        }
    }
    let mut skills = vec![];
    let mut broken = vec![];
    let mut entries: Vec<PathBuf> = std::fs::read_dir(&d)?.filter_map(|e| e.ok().map(|e| e.path())).filter(|p| p.extension().is_some_and(|x| x == "md")).collect();
    entries.sort();
    for p in entries {
        let id = p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
        match std::fs::read_to_string(&p).map_err(Error::from).and_then(|t| parse(&id, &t)) {
            Ok(s) => skills.push(s),
            Err(e) => broken.push(e.to_string()),
        }
    }
    Ok((skills, broken))
}

pub fn save(root: &Path, mut s: Skill) -> Result<Skill> {
    if s.name.trim().is_empty() {
        return Err(Error::Invalid("give the skill a name".into()));
    }
    if s.prompt.trim().is_empty() {
        return Err(Error::Invalid("write the prompt".into()));
    }
    if s.id.trim().is_empty() {
        s.id = slug(&s.name);
    }
    if !valid_id(&s.id) {
        return Err(Error::Invalid("the id may hold only letters, digits, - and _".into()));
    }
    let d = dir(root);
    std::fs::create_dir_all(&d)?;
    std::fs::write(d.join(format!("{}.md", s.id)), render(&s))?;
    Ok(s)
}

pub fn delete(root: &Path, id: &str) -> Result<()> {
    if !valid_id(id) {
        return Err(Error::Invalid("not a skill id".into()));
    }
    match std::fs::remove_file(dir(root).join(format!("{id}.md"))) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

fn skill(id: &str, name: &str, description: &str, tools: &[&str], prompt: &str) -> Skill {
    Skill { id: id.into(), name: name.into(), description: description.into(), tools: tools.iter().map(|t| t.to_string()).collect(), prompt: prompt.into() }
}

/// The skills Anvil starts with.
pub fn builtin() -> Vec<Skill> {
    vec![
        skill(
            "research-topic",
            "Research a topic with sources",
            "Search the web, read the best pages and answer with links to them.",
            &["searxng|duckduckgo|brave-search|tavily", "fetch|markitdown"],
            "Research this topic: {topic}\n\n1. Search for it with 2 or 3 different queries.\n2. Open the 3 to 5 most relevant, most recent results and read them.\n3. Answer in short paragraphs. After every claim, cite the page it came from as a Markdown link.\n4. End with a Sources list. Say plainly when sources disagree or when you could not confirm something.\n\nDo not invent URLs: cite only pages you opened.",
        ),
        skill(
            "summarize-folder",
            "Summarize a folder",
            "Read the files in an allowed folder and describe what is there.",
            &["filesystem"],
            "Summarize the folder {folder}.\n\n1. List the folder (and its subfolders, two levels deep).\n2. Read the README and up to 10 of the most important files.\n3. Write: what this folder is for, how it is organized, the key files with one line each, and anything that looks unfinished or out of date.\n\nOnly read files; do not create, move or edit anything.",
        ),
        skill(
            "compare-hub-models",
            "Compare models from the hub",
            "Read the Hugging Face model cards of a few models and compare them in a table.",
            &["fetch|markitdown"],
            "Compare these models: {models}\n\nFor each one, open its Hugging Face model card (https://huggingface.co/<publisher>/<repo>) and read it. Make one table with: parameters (total and active), context length, license, languages, whether it supports tool calling, recommended sampling settings, and the GGUF quantizations offered. Then say which one to pick for a 24 GB GPU and why, in three sentences. Mark any value you could not find as unknown.",
        ),
        skill(
            "repo-changes",
            "Explain recent changes in a repo",
            "Read the git log and diffs of a local repository and explain what changed.",
            &["git"],
            "Look at the last {count} commits of the repository. For each, read the message and the diff. Then write a short changelog grouped by area (features, fixes, docs, chores), naming the files that matter. Point out any change that looks risky. Only read; do not commit, branch or reset.",
        ),
        skill(
            "docs-answer",
            "Answer from current library docs",
            "Look up the current documentation of a library before answering a coding question.",
            &["context7"],
            "Question: {question}\n\nFirst resolve the library and fetch its current documentation for this topic. Answer with a short explanation and a working code example that follows those docs, and name the version the docs are for. If the docs do not cover it, say so instead of guessing.",
        ),
        skill(
            "remember-notes",
            "Keep notes in memory",
            "Store facts from this conversation in the local knowledge graph and recall them later.",
            &["memory"],
            "Read what is already stored about {subject}. Then add the new facts from my message as entities, relations and observations, without duplicating what is there. Finish with a short list of what you stored.\n\nMy message: {notes}",
        ),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builtins_round_trip_and_need_catalog_servers() {
        let cat = crate::tools::catalog::bundled();
        for s in builtin() {
            let back = parse(&s.id, &render(&s)).unwrap();
            assert_eq!(back, s);
            for req in &s.tools {
                for alt in req.split('|') {
                    assert!(cat.servers.iter().any(|x| x.id == alt), "{} needs unknown server {alt}", s.id);
                }
            }
            assert!(!render(&s).contains('\u{2014}'));
        }
    }

    #[test]
    fn missing_and_servers_pick_alternatives() {
        let s = builtin().into_iter().find(|s| s.id == "research-topic").unwrap();
        let enabled = vec!["duckduckgo".to_string(), "fetch".to_string(), "time".to_string()];
        assert!(s.missing(&enabled).is_empty());
        assert_eq!(s.servers(&enabled), vec!["duckduckgo", "fetch"]);
        assert_eq!(s.missing(&["fetch".to_string()]).len(), 1);
    }

    #[test]
    fn folder_is_seeded_once_then_user_owned() {
        let d = tempfile::tempdir().unwrap();
        let (skills, broken) = list(d.path()).unwrap();
        assert_eq!(skills.len(), builtin().len());
        assert!(broken.is_empty());
        delete(d.path(), "remember-notes").unwrap();
        std::fs::write(dir(d.path()).join("bad.md"), "no header").unwrap();
        let (skills, broken) = list(d.path()).unwrap();
        assert_eq!(skills.len(), builtin().len() - 1, "deleted built-ins stay deleted");
        assert_eq!(broken.len(), 1);
        let saved = save(d.path(), Skill { id: String::new(), name: "My Check!".into(), description: "d".into(), tools: vec!["time".into()], prompt: "What time is it?".into() }).unwrap();
        assert_eq!(saved.id, "my-check");
        assert!(list(d.path()).unwrap().0.iter().any(|s| s.id == "my-check"));
        assert!(save(d.path(), Skill { id: "../x".into(), name: "x".into(), description: String::new(), tools: vec![], prompt: "p".into() }).is_err());
        assert!(delete(d.path(), "..").is_err());
    }

    #[test]
    fn windows_line_endings_parse() {
        let s = parse("x", "---\r\nname: X\r\ntools: a, b|c\r\n---\r\nHello\r\n").unwrap();
        assert_eq!(s.tools, vec!["a", "b|c"]);
        assert_eq!(s.prompt, "Hello");
    }
}
