//! Read the models of a llama-swap `config.yaml` into profiles, through `command_import`.
//!
//! llama-swap starts one server per model from its `cmd`, on a port it picks (`${PORT}`), and
//! answers for all of them on one address. Anvil's llama.cpp router does the same, so a model
//! keeps its settings and its names (the router answers to them as aliases), and loses the port.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use serde::Deserialize;
use serde_json::Value;

use crate::command_import::{build_note, env_word, from_words, is_llama_server, name_from, one_line, CommandImport, TextImport};
use crate::profiles::split_args;
use crate::{Error, Result};

#[derive(Deserialize)]
struct Config {
    #[serde(default, deserialize_with = "or_empty")]
    models: BTreeMap<String, Model>,
    #[serde(default, deserialize_with = "or_empty")]
    macros: BTreeMap<String, Value>,
    #[serde(flatten)]
    other: BTreeMap<String, Value>,
}

#[derive(Deserialize)]
struct Model {
    #[serde(default, deserialize_with = "or_empty")]
    cmd: String,
    #[serde(default, deserialize_with = "or_empty")]
    env: Vec<String>,
    #[serde(default, deserialize_with = "or_empty")]
    aliases: Vec<String>,
    #[serde(default, deserialize_with = "or_empty")]
    macros: BTreeMap<String, Value>,
    #[serde(flatten)]
    other: BTreeMap<String, Value>,
}

/// A key with nothing after it is the same as no key.
fn or_empty<'de, D: serde::Deserializer<'de>, T: Deserialize<'de> + Default>(d: D) -> std::result::Result<T, D::Error> {
    Ok(Option::deserialize(d)?.unwrap_or_default())
}

/// Settings that change how models are served and have no place in a profile.
const LEFT_OUT: &[&str] = &["groups", "matrix", "routing", "hooks", "peers", "globalTTL", "ttl", "filters", "concurrencyLimit"];

/// The longest a command may get once its macros are filled in.
const MAX_COMMAND: usize = 64 * 1024;

fn parse(input: &str) -> std::result::Result<Config, yaml_serde::Error> {
    let mut yaml: yaml_serde::Value = yaml_serde::from_str(input)?;
    // `<<: *shared`, which configurations use to repeat settings.
    yaml.apply_merge()?;
    yaml_serde::from_value(yaml)
}

pub fn from_config(input: &str, home: Option<&Path>) -> Result<TextImport> {
    let config = parse(input).map_err(|e| Error::Invalid(format!("this llama-swap configuration could not be read: {e}")))?;
    if config.models.is_empty() {
        return Err(Error::Invalid("this llama-swap configuration lists no models".into()));
    }
    let mut found = Vec::new();
    let mut notes = Vec::new();
    let mut programs = Vec::new();
    for (id, model) in &config.models {
        match read_model(id, model, &config.macros, home) {
            Ok((read, program)) => {
                found.push(read);
                programs.push(program);
            }
            Err(e) => notes.push(format!("Skipped {id}: {}", reason(e))),
        }
    }
    let programs: BTreeSet<&String> = programs.iter().collect();
    notes.extend(programs.into_iter().filter_map(|p| build_note(p)));
    let locked = config.other.get("apiKeys").is_some_and(|k| k.as_array().is_some_and(|a| !a.is_empty()));
    if locked {
        notes.push("llama-swap asked for an API key. Anvil's router does not until you turn on its key in Settings.".into());
    }
    let used: BTreeSet<&str> = config.other.keys().chain(config.models.values().flat_map(|m| m.other.keys())).map(String::as_str).collect();
    let left: Vec<&str> = LEFT_OUT.iter().copied().filter(|k| used.contains(k)).collect();
    if !left.is_empty() {
        notes.push(format!("Not carried over from llama-swap: {}.", left.join(", ")));
    }
    Ok(TextImport { config: true, found, notes })
}

/// The message without the "invalid: " an error starts with.
fn reason(e: Error) -> String {
    match e {
        Error::Invalid(m) => m,
        e => e.to_string(),
    }
}

/// The profile of one model, and the program its command runs.
fn read_model(id: &str, model: &Model, shared: &BTreeMap<String, Value>, home: Option<&Path>) -> Result<(CommandImport, String)> {
    // A model's own macros win over the shared ones.
    let mut macros: BTreeMap<&str, String> = BTreeMap::new();
    for (k, v) in shared.iter().chain(&model.macros) {
        macros.insert(k, scalar(v));
    }
    macros.insert("MODEL_ID", id.to_string());

    let command = one_line(&fill(&model.cmd, &macros)?);
    let mut words = split_args(&command).map_err(|e| Error::Invalid(format!("its command has an {e}")))?;
    let program = match words.iter().find(|w| env_word(w).is_none() && *w != "env") {
        Some(w) if is_llama_server(w) => w.clone(),
        Some(w) => return Err(Error::Invalid(format!("it runs {w}, not llama-server"))),
        None => return Err(Error::Invalid("it has no command".into())),
    };
    let mut notes = Vec::new();
    if take(&mut words, "--port", |v| v == "${PORT}").is_some() {
        // Only llama-swap talks to this server, so the address says nothing about how it is used.
        if let Some(host) = take(&mut words, "--host", |_| true).filter(|h| h != "127.0.0.1" && h != "localhost") {
            notes.push(format!("Left out --host {host}: Anvil's router has its own address, in Settings."));
        }
    }
    let mut read = from_words(words, home)?;
    let p = &mut read.profile;
    p.name = name_from(id);
    for entry in &model.env {
        match env_word(&fill(entry, &macros)?) {
            Some((k, v)) => {
                p.env.insert(k, v);
            }
            None => notes.push(format!("Left out the environment entry {entry}: it is not NAME=value.")),
        }
    }
    for (k, _) in p.env.iter().filter(|(_, v)| v.contains("${")) {
        notes.push(format!("{k} is filled in from a variable, which Anvil does not do. Write the value instead."));
    }
    // Every name tools know the model by.
    let mut names: Vec<&str> = model.aliases.iter().map(String::as_str).collect();
    if p.name != *id {
        names.insert(0, id);
    }
    if !names.is_empty() {
        take(&mut p.args, "--alias", |_| true);
        p.args.extend(["--alias".into(), names.join(",")]);
    }
    read.notes.splice(0..0, notes);
    read.problems = read.profile.validate();
    Ok((read, program))
}

fn scalar(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        v => v.to_string(),
    }
}

/// Fill in `${name}`, and the macros inside the values too. An unknown name stays as it is.
fn fill(text: &str, macros: &BTreeMap<&str, String>) -> Result<String> {
    let mut text = text.to_string();
    // Deeper than any real nesting; a macro that names itself stops here.
    for _ in 0..10 {
        let mut next = String::new();
        let mut rest = text.as_str();
        while let Some((before, after)) = rest.split_once("${") {
            next.push_str(before);
            match after.split_once('}').and_then(|(name, tail)| Some((macros.get(name)?, tail))) {
                Some((value, tail)) => {
                    next.push_str(value);
                    rest = tail;
                }
                None => {
                    next.push_str("${");
                    rest = after;
                }
            }
            if next.len() > MAX_COMMAND {
                return Err(Error::Invalid("its macros make a command too long to read".into()));
            }
        }
        next.push_str(rest);
        if next == text {
            return Ok(text);
        }
        text = next;
    }
    Err(Error::Invalid("one of its macros refers to itself".into()))
}

/// Remove `flag value` or `flag=value` when the value passes `matches`, and return the value.
fn take(words: &mut Vec<String>, flag: &str, matches: impl Fn(&str) -> bool) -> Option<String> {
    let inline = |w: &str| w.strip_prefix(flag).and_then(|r| r.strip_prefix('=')).map(str::to_string);
    let at = words.iter().position(|w| w == flag || inline(w).is_some())?;
    let joined = inline(&words[at]);
    let value = joined.clone().or_else(|| words.get(at + 1).cloned())?;
    if !matches(&value) {
        return None;
    }
    words.drain(at..at + if joined.is_some() { 1 } else { 2 });
    Some(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::command_import::from_text;

    fn read(yaml: &str) -> TextImport {
        from_text(yaml, Some(Path::new("/home/me"))).unwrap()
    }

    const CONFIG: &str = r#"
# my models
healthCheckTimeout: 300
startPort: 10001
macros:
  "server": >
    /opt/llama.cpp/llama-server --port ${PORT} --host 0.0.0.0 -ngl ${layers}
  layers: 99
  ctx: 8192
models:
  "qwen3:8b":
    cmd: |
      # the fast one
      ${server} \
      -m ~/models/qwen3-8b.gguf
      -c ${ctx} -np 2
    aliases: ["gpt-4o-mini", "coder"]
    ttl: 300
    env:
      - "CUDA_VISIBLE_DEVICES=0"
  big:
    macros:
      ctx: 65536
    cmd: ${server} -m /m/${MODEL_ID}.gguf -c ${ctx}
  whisper:
    cmd: docker run --rm -p ${PORT}:8080 whisper
groups:
  all: { swap: true, members: [big] }
"#;

    #[test]
    fn models_become_router_profiles() {
        let r = read(CONFIG);
        assert!(r.config);
        assert_eq!(r.found.iter().map(|f| f.profile.name.as_str()).collect::<Vec<_>>(), ["big", "qwen3-8b"]);
        let (big, qwen) = (&r.found[0].profile, &r.found[1].profile);
        assert_eq!((big.model.as_str(), big.context, big.args.len()), ("/m/big.gguf", Some(65536), 0));
        assert_eq!(qwen.model, Path::new("/home/me").join("models/qwen3-8b.gguf").to_string_lossy());
        assert_eq!((qwen.context, qwen.parallel, qwen.port, qwen.own_server), (Some(4096), Some(2), None, false));
        assert_eq!(qwen.args, ["--alias", "qwen3:8b,gpt-4o-mini,coder"], "tools keep the names they use");
        assert_eq!(qwen.env.get("CUDA_VISIBLE_DEVICES").map(String::as_str), Some("0"));
        assert!(r.found.iter().all(|f| f.problems.is_empty()), "{r:?}");
        assert!(r.found[0].notes[0].contains("--host 0.0.0.0"));
        assert_eq!(r.notes, ["Skipped whisper: it runs docker, not llama-server", "Anvil starts the llama.cpp build chosen on the Engines page, not /opt/llama.cpp/llama-server.", "Not carried over from llama-swap: groups, ttl."]);
    }

    #[test]
    fn a_fixed_port_keeps_a_server_of_its_own() {
        let r = read("models:\n  a:\n    env:\n    proxy: http://127.0.0.1:9001\n    cmd: llama-server --port 9001 -m a.gguf");
        assert_eq!((r.found[0].profile.port, r.found[0].profile.own_server), (Some(9001), true));
    }

    #[test]
    fn a_key_is_pointed_out_and_never_shown() {
        let r = read("apiKeys: [sk-secret]\nmodels:\n  a:\n    cmd: llama-server --port ${PORT} -m a.gguf");
        assert!(r.notes.len() == 1 && r.notes[0].contains("API key"), "{:?}", r.notes);
        assert!(!format!("{r:?}").contains("sk-secret"));
        assert!(read("apiKeys: []\nmodels:\n  a:\n    cmd: llama-server -m a.gguf").notes.is_empty());
    }

    #[test]
    fn a_variable_from_the_environment_is_pointed_out_and_never_read() {
        let r = read("models:\n  a:\n    cmd: llama-server --port ${PORT} -m ${env.HOME}/a.gguf\n    env: [\"HF_TOKEN=${env.HF_TOKEN}\"]");
        assert_eq!(r.found[0].profile.model, "${env.HOME}/a.gguf");
        assert_eq!(r.found[0].notes.len(), 2, "{:?}", r.found[0].notes);
    }

    #[test]
    fn says_what_is_wrong_with_a_configuration() {
        let err = |t: &str| from_text(t, None).unwrap_err().to_string();
        assert!(err("models:\n").contains("no models"));
        assert!(err("models: {}").contains("no models"));
        assert!(err("models:\n  a: [").contains("could not be read"));
        let looped = read("macros: {a: '${b}${b}', b: '${a}'}\nmodels:\n  x:\n    cmd: llama-server ${a}\n  y:\n    cmd: ''");
        assert!(looped.found.is_empty());
        assert_eq!(looped.notes.len(), 2, "{:?}", looped.notes);
        assert!(looped.notes[1].contains("no command"));
    }

    #[test]
    fn shared_blocks_are_filled_in_but_not_without_end() {
        let r = read("shared: &s\n  cmd: llama-server --port ${PORT} -m /m/${MODEL_ID}.gguf\n  aliases: [coder]\nmodels:\n  a:\n    <<: *s\n    aliases: [mine]\n");
        assert_eq!((r.found[0].profile.model.as_str(), r.found[0].profile.args[1].as_str()), ("/m/a.gguf", "mine"));
        let mut bomb = String::from("a0: &a0 [x, x, x, x, x, x, x, x, x, x]\n");
        for i in 1..12 {
            bomb.push_str(&format!("a{i}: &a{i} [{}]\n", vec![format!("*a{}", i - 1); 10].join(", ")));
        }
        let e = from_text(&format!("{bomb}models:\n  a: {{cmd: llama-server -m a.gguf}}\n"), None).unwrap_err().to_string();
        assert!(e.contains("could not be read"), "{e}");
    }

    #[test]
    fn a_command_is_still_a_command() {
        assert!(!read("llama-server -m models:a.gguf").config);
    }
}
