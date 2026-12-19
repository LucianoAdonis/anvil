//! Token-efficient tool runs: send a small model only the tools and skills it needs.
//!
//! Small models pick tools worse as the list grows (Llama 3.1 8B failed a benchmark with 46
//! tools and passed with 19), and every tool description is read again on every step. So when
//! a run has more than `LOADOUT_THRESHOLD` tools, the model gets full descriptions for the few
//! that match the user's message (`LOADOUT_START`) and one `anvil__find_tools` tool whose
//! description lists the rest by name and a short line. Calling it loads the named tools for
//! the next step. A tool called by name without loading it first still runs.
//!
//! Skills work the same way: instead of a skill's whole procedure in the system prompt, the
//! model sees `anvil__use_skill` with each skill's name and one line, and the procedure arrives
//! as that tool's result when it asks for it.

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::agent::{openai_tools, ToolBinding};

/// More tools than this and only a loadout is sent in full.
pub const LOADOUT_THRESHOLD: usize = 12;
/// ...and only when the full descriptions would take more than this share of the context
/// (or `LOADOUT_TOKENS` when the context is not known). A loadout costs a round trip to load a
/// tool, and every change to the tool list makes the engine read the prompt again: on L's Mac
/// (2026-12-16, 40 tools, 2,400 tokens, 16K context) it cut tool tokens per step by 73% but
/// made tasks about twice as slow, with the same accuracy. It pays off when tool descriptions
/// crowd the context, not before.
pub const LOADOUT_SHARE: f64 = 0.25;
pub const LOADOUT_TOKENS: u64 = 8000;

/// Whether a run with these tools should start from a loadout (see `LOADOUT_SHARE`).
pub fn worth_it(bindings: &[ToolBinding], context_tokens: Option<u64>) -> bool {
    if bindings.len() <= LOADOUT_THRESHOLD {
        return false;
    }
    let full: u64 = openai_tools(bindings).iter().map(super::agent::estimate_tokens).sum();
    match context_tokens.filter(|c| *c > 0) {
        Some(ctx) => full as f64 > ctx as f64 * LOADOUT_SHARE,
        None => full > LOADOUT_TOKENS,
    }
}
/// Tools sent in full at the start of a loadout run.
pub const LOADOUT_START: usize = 5;
/// The tool that loads more tools.
pub const FIND_TOOLS: &str = "anvil__find_tools";
/// The tool that returns a skill's procedure.
pub const USE_SKILL: &str = "anvil__use_skill";

/// A skill the model may load during a run.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SkillOffer {
    pub id: String,
    pub name: String,
    pub description: String,
    pub prompt: String,
}

/// The first sentence (or line) of a description, at most `max` characters.
pub fn short_line(text: &str, max: usize) -> String {
    let line = text.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("");
    let end = line.find(". ").map(|i| i + 1).unwrap_or(line.len());
    let s = &line[..end];
    if s.chars().count() <= max {
        s.to_string()
    } else {
        let cut: String = s.chars().take(max.saturating_sub(3)).collect();
        format!("{}...", cut.trim_end())
    }
}

fn words(text: &str) -> BTreeSet<String> {
    text.split(|c: char| !c.is_alphanumeric())
        .map(str::to_lowercase)
        .filter(|w| w.chars().count() >= 3 && !STOP.contains(&w.as_str()))
        .collect()
}

const STOP: [&str; 24] = [
    "the", "and", "for", "with", "that", "this", "from", "you", "your", "are", "can", "what", "when", "how", "use", "into", "about", "please", "will", "have", "all", "any", "not", "its",
];

/// Tools ranked by how many words they share with `query` (name and description), best first;
/// tools with no shared word are left out. Ties keep the original order.
pub fn rank_tools(bindings: &[ToolBinding], query: &str) -> Vec<usize> {
    let q = words(query);
    let mut scored: Vec<(usize, usize)> = bindings
        .iter()
        .enumerate()
        .map(|(i, b)| {
            let text = format!("{} {} {}", b.function.replace("__", " ").replace(['_', '-'], " "), b.tool.title.clone().unwrap_or_default(), b.tool.description.clone().unwrap_or_default());
            (i, words(&text).intersection(&q).count())
        })
        .filter(|(_, s)| *s > 0)
        .collect();
    scored.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    scored.into_iter().map(|(i, _)| i).collect()
}

/// The loadout a run starts with: `None` (send every tool) at or under the threshold, else the
/// best `LOADOUT_START` matches for the user's message.
pub fn initial_loadout(bindings: &[ToolBinding], query: &str, enabled: bool) -> Option<BTreeSet<String>> {
    if !enabled || bindings.len() <= LOADOUT_THRESHOLD {
        return None;
    }
    Some(rank_tools(bindings, query).into_iter().take(LOADOUT_START).map(|i| bindings[i].function.clone()).collect())
}

/// The text of the newest user message (text parts joined), the query for `initial_loadout`.
pub fn last_user_text(messages: &[Value]) -> String {
    let Some(m) = messages.iter().rev().find(|m| m["role"] == "user") else { return String::new() };
    match &m["content"] {
        Value::String(s) => s.clone(),
        Value::Array(parts) => parts.iter().filter_map(|p| p["text"].as_str()).collect::<Vec<_>>().join("\n"),
        _ => String::new(),
    }
}

/// The tools sent on one step: every tool, or the loadout plus `anvil__find_tools` listing the
/// rest; plus `anvil__use_skill` when skills are offered.
pub fn step_tools(bindings: &[ToolBinding], loadout: Option<&BTreeSet<String>>, skills: &[SkillOffer]) -> Vec<Value> {
    let mut out = match loadout {
        None => openai_tools(bindings),
        Some(active) => {
            let chosen: Vec<ToolBinding> = bindings.iter().filter(|b| active.contains(&b.function)).cloned().collect();
            let mut tools = openai_tools(&chosen);
            let rest: Vec<String> = bindings
                .iter()
                .filter(|b| !active.contains(&b.function))
                .map(|b| format!("{}: {}", b.function, short_line(&b.tool.description.clone().or_else(|| b.tool.title.clone()).unwrap_or_default(), 80)))
                .collect();
            if !rest.is_empty() {
                let description = format!("Load more tools by name before calling them. Available:\n{}", rest.join("\n"));
                tools.push(json!({"type": "function", "function": {"name": FIND_TOOLS, "description": description, "parameters": {"type": "object", "properties": {"names": {"type": "array", "items": {"type": "string"}, "description": "Tool names from the list"}}, "required": ["names"]}}}));
            }
            tools
        }
    };
    if !skills.is_empty() {
        let list: Vec<String> = skills.iter().map(|s| format!("{}: {}", s.name, short_line(&s.description, 100))).collect();
        let names: Vec<&str> = skills.iter().map(|s| s.name.as_str()).collect();
        let description = format!("Get step-by-step instructions for a task before starting it. Skills:\n{}", list.join("\n"));
        out.push(json!({"type": "function", "function": {"name": USE_SKILL, "description": description, "parameters": {"type": "object", "properties": {"name": {"type": "string", "enum": names}}, "required": ["name"]}}}));
    }
    out
}

/// Names from `anvil__find_tools` arguments: a list, one string, or a comma-separated string.
fn requested_names(args: &Value) -> Vec<String> {
    let v = if args.get("names").is_some() { &args["names"] } else { args.get("name").unwrap_or(args) };
    match v {
        Value::Array(a) => a.iter().filter_map(|x| x.as_str()).flat_map(|s| s.split(',')).map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect(),
        Value::String(s) => s.split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect(),
        _ => vec![],
    }
}

/// Load the tools `args` names into `loadout`. A name matches a tool's full name, or its name
/// after the server prefix, ignoring case. Returns the reply for the model.
pub fn load_tools(bindings: &[ToolBinding], loadout: &mut BTreeSet<String>, args: &Value) -> String {
    let names = requested_names(args);
    let mut loaded = vec![];
    let mut unknown = vec![];
    for n in &names {
        let n_l = n.to_lowercase();
        let hit = bindings.iter().find(|b| b.function.to_lowercase() == n_l).or_else(|| bindings.iter().find(|b| b.tool.name.to_lowercase() == n_l));
        match hit {
            Some(b) => {
                loadout.insert(b.function.clone());
                loaded.push(b.function.clone());
            }
            None => unknown.push(n.clone()),
        }
    }
    let mut text = if loaded.is_empty() { "No tools were loaded.".to_string() } else { format!("Loaded: {}. Call them now.", loaded.join(", ")) };
    if !unknown.is_empty() {
        text.push_str(&format!(" Unknown: {}; use names from the list.", unknown.join(", ")));
    }
    text
}

/// The procedure of the skill `args` names (by name or id, ignoring case), for the model.
pub fn skill_text(skills: &[SkillOffer], args: &Value) -> String {
    let wanted = requested_names(args).into_iter().next().unwrap_or_default().to_lowercase();
    match skills.iter().find(|s| s.name.to_lowercase() == wanted || s.id.to_lowercase() == wanted) {
        Some(s) => format!("Skill: {}\n{}\n\nFill the {{placeholders}} from the user's message.", s.name, s.prompt.trim()),
        None => format!("There is no skill named {wanted}. Skills: {}.", skills.iter().map(|s| s.name.as_str()).collect::<Vec<_>>().join(", ")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tools::catalog::{Network, Risk};
    use crate::tools::mcp::{McpTool, ToolHints};

    fn binding(server: &str, name: &str, description: &str) -> ToolBinding {
        let tool = McpTool { name: name.into(), title: None, description: Some(description.into()), input_schema: json!({"type": "object", "properties": {"q": {"type": "string"}}}), hints: ToolHints { read_only: Some(true), destructive: None, idempotent: None, open_world: None } };
        ToolBinding { function: format!("{server}__{name}"), server: server.into(), tool, risk: Risk::Read, network: Network::Local, allowed: false, trust_hints: true }
    }

    fn many() -> Vec<ToolBinding> {
        let mut b = vec![
            binding("fetch", "fetch", "Fetch a web page and return it as Markdown."),
            binding("git", "git_log", "Show the commit log of a repository."),
            binding("git", "git_diff", "Show changes in the working tree of a repository."),
            binding("filesystem", "read_file", "Read a file from an allowed folder."),
            binding("filesystem", "write_file", "Write a file in an allowed folder."),
            binding("time", "get_current_time", "Current time in a time zone."),
        ];
        for i in 0..14 {
            b.push(binding("misc", &format!("tool_{i}"), &format!("Does unrelated thing number {i}.")));
        }
        b
    }

    #[test]
    fn small_runs_send_every_tool() {
        let b: Vec<ToolBinding> = many().into_iter().take(LOADOUT_THRESHOLD).collect();
        assert_eq!(initial_loadout(&b, "anything", true), None);
        assert_eq!(initial_loadout(&many(), "anything", false), None);
        assert_eq!(step_tools(&b, None, &[]).len(), LOADOUT_THRESHOLD);
    }

    #[test]
    fn large_runs_start_with_matching_tools_and_a_catalog() {
        let b = many();
        let start = initial_loadout(&b, "Show me the last commits in this repository", true).unwrap();
        assert!(start.contains("git__git_log") && start.contains("git__git_diff"), "{start:?}");
        assert!(start.len() <= LOADOUT_START);
        let tools = step_tools(&b, Some(&start), &[]);
        assert_eq!(tools.len(), start.len() + 1);
        let find = tools.iter().find(|t| t["function"]["name"] == FIND_TOOLS).unwrap();
        let desc = find["function"]["description"].as_str().unwrap();
        assert!(desc.contains("fetch__fetch: Fetch a web page and return it as Markdown."));
        assert!(!desc.contains("git__git_log"));
        // Far fewer tokens than every full description.
        let all: u64 = openai_tools(&b).iter().map(super::super::agent::estimate_tokens).sum();
        let some: u64 = tools.iter().map(super::super::agent::estimate_tokens).sum();
        assert!(some * 2 < all, "{some} vs {all}");
    }

    #[test]
    fn a_loadout_only_when_descriptions_crowd_the_context() {
        let b = many();
        let full: u64 = openai_tools(&b).iter().map(super::super::agent::estimate_tokens).sum();
        assert!(worth_it(&b, Some(full * 2)), "descriptions take half the context");
        assert!(!worth_it(&b, Some(full * 8)), "an eighth of the context: send them all");
        assert!(!worth_it(&b, None), "a few hundred tokens with no known context");
        assert!(!worth_it(&b[..LOADOUT_THRESHOLD], Some(1)), "few tools: never");
    }

    #[test]
    fn find_tools_loads_by_full_or_short_name() {
        let b = many();
        let mut active = BTreeSet::new();
        let reply = load_tools(&b, &mut active, &json!({"names": ["fetch__fetch", "READ_FILE", "nope"]}));
        assert_eq!(reply, "Loaded: fetch__fetch, filesystem__read_file. Call them now. Unknown: nope; use names from the list.");
        assert!(active.contains("filesystem__read_file"));
        assert_eq!(load_tools(&b, &mut active, &json!({"names": "git_log, git_diff"})), "Loaded: git__git_log, git__git_diff. Call them now.");
        assert_eq!(load_tools(&b, &mut active, &json!({})), "No tools were loaded.");
        // Everything loaded: no catalog tool any more.
        let all: BTreeSet<String> = b.iter().map(|x| x.function.clone()).collect();
        assert!(step_tools(&b, Some(&all), &[]).iter().all(|t| t["function"]["name"] != FIND_TOOLS));
    }

    #[test]
    fn skills_are_offered_by_name_and_loaded_on_request() {
        let skills = vec![SkillOffer { id: "research".into(), name: "Research a topic".into(), description: "Search, read, answer with links. More text.".into(), prompt: "1. Search for {topic}.\n".into() }];
        let tools = step_tools(&many()[..2], None, &skills);
        let t = tools.iter().find(|t| t["function"]["name"] == USE_SKILL).unwrap();
        assert!(t["function"]["description"].as_str().unwrap().contains("Research a topic: Search, read, answer with links."));
        assert!(!t.to_string().contains("Search for {topic}"), "the procedure is not sent until asked for");
        assert!(skill_text(&skills, &json!({"name": "research a topic"})).starts_with("Skill: Research a topic\n1. Search for {topic}."));
        assert!(skill_text(&skills, &json!({"name": "research"})).starts_with("Skill: Research a topic"));
        assert_eq!(skill_text(&skills, &json!({"name": "x"})), "There is no skill named x. Skills: Research a topic.");
    }

    #[test]
    fn short_lines_and_user_text() {
        assert_eq!(short_line("Fetch a page. Then more.", 80), "Fetch a page.");
        assert_eq!(short_line("\n  Long words here forever", 12), "Long word...");
        assert_eq!(last_user_text(&[json!({"role": "user", "content": [{"type": "text", "text": "hi"}, {"type": "image_url"}]}), json!({"role": "assistant", "content": "x"})]), "hi");
    }
}
