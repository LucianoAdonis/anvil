//! Turn a `llama-server` command someone already uses into a profile, so a working setup does not
//! have to be retyped field by field.
//!
//! The inverse of `Profile::llama_server_args_with`: each flag a profile has a field for goes into
//! that field, in any of its spellings, and everything else stays in the raw arguments exactly as
//! written. Nothing is saved or started here; the editor opens the result as an unsaved draft.

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::engines::EngineKind;
use crate::profiles::{is_windows_reserved, network_host, quote_arg, split_args, valid_env_name, CpuMoe, GpuLayers, Profile, Thinking, KV_CACHE_TYPES};
use crate::{Error, Result};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct CommandImport {
    pub profile: Profile,
    /// What the user should know before saving, as sentences: a part that was left out, or one
    /// that works differently in Anvil.
    pub notes: Vec<String>,
    /// Why it cannot be saved as it is (`Profile::validate`).
    #[serde(default)]
    pub problems: Vec<String>,
}

/// What a pasted text held: one command, or the models of a llama-swap configuration.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct TextImport {
    /// The text is a llama-swap configuration.
    pub config: bool,
    pub found: Vec<CommandImport>,
    /// What stayed behind, for the whole text.
    pub notes: Vec<String>,
}

/// Read a pasted text: a llama-swap configuration when it has a `models:` map, else a command.
pub fn from_text(input: &str, home: Option<&Path>) -> Result<TextImport> {
    if input.trim_start_matches('\u{feff}').lines().any(|l| l.starts_with("models:")) {
        return crate::swap_import::from_config(input, home);
    }
    Ok(TextImport { config: false, found: vec![from_command(input, home)?], notes: vec![] })
}

/// Lines joined where a shell joins them: a `\` (bash), `^` (cmd) or backtick (PowerShell) at the
/// end of a line. A pasted prompt sign (`$ `, `> `) is dropped, and so are comment lines.
pub(crate) fn one_line(text: &str) -> String {
    let mut out = String::new();
    for line in text.trim_start_matches('\u{feff}').lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let line = line.strip_prefix("$ ").or_else(|| line.strip_prefix("> ")).unwrap_or(line);
        let line = line.strip_suffix(['\\', '^', '`']).unwrap_or(line);
        out.push_str(line);
        out.push(' ');
    }
    out
}

pub(crate) fn is_llama_server(word: &str) -> bool {
    let name = word.rsplit(['/', '\\']).next().unwrap_or(word).to_ascii_lowercase();
    matches!(name.strip_suffix(".exe").unwrap_or(&name), "llama-server")
}

/// Where the shell takes over again: a pipe, a redirect, or a second command.
fn ends_command(word: &str) -> bool {
    matches!(word, "|" | "||" | "&" | "&&" | ";") || word.starts_with('>') || word.starts_with("1>") || word.starts_with("2>") || word.starts_with("&>")
}

/// `NAME=value`, or PowerShell's `$env:NAME=value;`.
pub(crate) fn env_word(word: &str) -> Option<(String, String)> {
    let word = word.strip_prefix("$env:").map(|w| w.trim_end_matches(';')).unwrap_or(word);
    let (k, v) = word.split_once('=')?;
    valid_env_name(k).then(|| (k.to_string(), v.to_string()))
}

/// A profile name from an alias or a file name: only what `Profile::validate` allows.
pub(crate) fn name_from(text: &str) -> String {
    let base = text.rsplit(['/', '\\']).next().unwrap_or(text);
    let base = if base.to_ascii_lowercase().ends_with(".gguf") { &base[..base.len() - 5] } else { base };
    // The first file of a split model: "big-00001-of-00003".
    let base = match base.rsplit_once("-of-").and_then(|(a, n)| Some((a.rsplit_once('-')?, n))) {
        Some(((stem, part), n)) if !stem.is_empty() && [part, n].iter().all(|x| x.len() == 5 && x.bytes().all(|b| b.is_ascii_digit())) => stem,
        _ => base,
    };
    let clean: String = base.chars().map(|c| if c.is_ascii_alphanumeric() || "-_.".contains(c) { c } else { '-' }).collect();
    let clean = clean.trim_matches(['-', '.']);
    if clean.is_empty() || is_windows_reserved(clean) {
        "imported".into()
    } else {
        clean.into()
    }
}

fn on_off(v: &str) -> Option<bool> {
    match v.to_ascii_lowercase().as_str() {
        "on" | "enabled" | "true" | "1" => Some(true),
        "off" | "disabled" | "false" | "0" => Some(false),
        _ => None,
    }
}

/// Reads one flag at a time off the command line.
struct Words {
    all: Vec<String>,
    at: usize,
}

impl Words {
    fn next(&mut self) -> Option<String> {
        let w = self.all.get(self.at).cloned();
        self.at += 1;
        w
    }
    fn peek(&self) -> Option<&str> {
        self.all.get(self.at).map(String::as_str)
    }
}

/// Set `field` from `value` when it parses; `None` hands the flag back for the raw arguments.
fn set<T: std::str::FromStr>(field: &mut Option<T>, value: &str) -> Option<()> {
    *field = Some(value.trim().parse().ok()?);
    Some(())
}

fn text(field: &mut Option<String>, value: &str) -> Option<()> {
    *field = Some(value.to_string());
    Some(())
}

/// Read a pasted `llama-server` command. `home` replaces a leading `~/`, which a shell would have
/// expanded. An error says what to paste instead.
pub fn from_command(input: &str, home: Option<&Path>) -> Result<CommandImport> {
    let words = split_args(&one_line(input)).map_err(|e| Error::Invalid(format!("the command has an {e}")))?;
    let build = words.iter().find(|w| is_llama_server(w)).and_then(|w| build_note(w));
    let mut read = from_words(words, home)?;
    read.notes.extend(build);
    Ok(read)
}

/// The command names one llama-server file; a profile runs the build Anvil has chosen.
pub(crate) fn build_note(program: &str) -> Option<String> {
    program.contains(['/', '\\']).then(|| format!("Anvil starts the llama.cpp build chosen on the Engines page, not {program}."))
}

pub(crate) fn from_words(words: Vec<String>, home: Option<&Path>) -> Result<CommandImport> {
    let program = words.iter().position(|w| is_llama_server(w));
    let start = match program {
        Some(i) => i + 1,
        // Only the flags were pasted.
        None if words.first().is_some_and(|w| w.starts_with('-')) => 0,
        None => return Err(Error::Invalid("paste a llama-server command, for example: llama-server -m model.gguf -c 32768".into())),
    };
    let mut p = Profile { thinking: Thinking::Default, ..Profile::default() };
    p.engine = EngineKind::LlamaCpp;
    let mut notes = Vec::new();
    let mut raw: Vec<String> = Vec::new();

    let mut before = Vec::new();
    for w in &words[..start.saturating_sub(1)] {
        match env_word(w) {
            Some((k, v)) => {
                p.env.insert(k, v);
            }
            None if matches!(w.as_str(), "env" | "exec" | "nohup" | "export" | "set" | "&" | "&&" | ";") => {}
            None => before.push(quote_arg(w)),
        }
    }
    if !before.is_empty() {
        notes.push(format!("Left out what comes before llama-server: {}", before.join(" ")));
    }

    let mut args = Words { all: words, at: start };
    let mut total: Option<u64> = None;
    let mut alias: Option<String> = None;
    let mut host: Option<String> = None;
    while let Some(word) = args.next() {
        if ends_command(&word) {
            let rest: Vec<String> = args.all[args.at - 1..].iter().map(|w| quote_arg(w)).collect();
            if rest != ["&"] {
                notes.push(format!("Left out what comes after the command: {}", rest.join(" ")));
            }
            break;
        }
        let (flag, inline) = match word.split_once('=') {
            Some((f, v)) if f.starts_with("--") => (f.to_string(), Some(v.to_string())),
            _ => (word.clone(), None),
        };
        // Flags that stand alone, or whose value may be missing.
        let alone = match flag.as_str() {
            "-fa" | "--flash-attn" => {
                let value = inline.clone().or_else(|| args.peek().filter(|v| *v == "auto" || on_off(v).is_some()).map(str::to_string));
                if inline.is_none() && value.is_some() {
                    args.next();
                }
                // Older builds took the bare flag as "on".
                p.flash_attention = value.map_or(Some(true), |v| on_off(&v));
                true
            }
            "-cmoe" | "--cpu-moe" => {
                p.cpu_moe = Some(CpuMoe::All);
                true
            }
            "--mlock" => {
                p.mlock = true;
                true
            }
            "--no-mmap" => {
                p.no_mmap = true;
                true
            }
            "--mmap" => {
                p.no_mmap = false;
                true
            }
            "--no-mmproj" => {
                p.mmproj = Some("off".into());
                true
            }
            // Anvil always passes it.
            "--jinja" => true,
            "--models-preset" | "--models-dir" => {
                return Err(Error::Invalid(format!("{flag} starts llama-server as a router for many models. Anvil runs a router of its own; paste the command of one model")));
            }
            _ => false,
        };
        if alone {
            continue;
        }
        if !takes_value(&flag) {
            raw.push(word);
            continue;
        }
        let Some(mut value) = inline.or_else(|| args.next()) else {
            return Err(Error::Invalid(format!("{flag} has no value after it")));
        };
        if let (Some(rest), Some(h)) = (value.strip_prefix("~/"), home) {
            value = h.join(rest).to_string_lossy().into_owned();
        }
        let v = value.as_str();
        let known = match flag.as_str() {
            "-m" | "--model" => {
                p.model = value.clone();
                Some(())
            }
            "-hf" | "-hfr" | "--hf-repo" => {
                notes.push(format!("{flag} {v} downloads the model from Hugging Face. Download it on the Models page, then use that file as the model."));
                Some(())
            }
            "-a" | "--alias" => {
                alias = Some(value.clone());
                Some(())
            }
            "-c" | "--ctx-size" => v.parse().ok().map(|n: u64| total = (n > 0).then_some(n)),
            "-np" | "--parallel" => match v {
                "-1" => {
                    p.parallel = None;
                    Some(())
                }
                _ => set(&mut p.parallel, v),
            },
            "-ngl" | "--gpu-layers" | "--n-gpu-layers" => match v {
                "auto" => Some(GpuLayers::Auto),
                "all" => Some(GpuLayers::Max),
                "0" => Some(GpuLayers::Off),
                _ => v.parse().ok().map(GpuLayers::Count),
            }
            .map(|g| p.gpu_layers = g),
            "--host" => {
                host = Some(value.clone());
                Some(())
            }
            "--port" => set(&mut p.port, v),
            "-ctk" | "--cache-type-k" if is_kv(v) => text(&mut p.kv_cache, v),
            "-ctv" | "--cache-type-v" if is_kv(v) => text(&mut p.kv_cache_v, v),
            "-ncmoe" | "--n-cpu-moe" => v.parse().ok().map(|n| p.cpu_moe = (n > 0).then_some(CpuMoe::Layers(n))),
            "-b" | "--batch-size" => set(&mut p.batch, v),
            "-ub" | "--ubatch-size" => set(&mut p.ubatch, v),
            "-t" | "--threads" => set(&mut p.threads, v),
            "-tb" | "--threads-batch" => set(&mut p.threads_batch, v),
            "-lm" | "--load-mode" => match v {
                "mmap" => Some((false, false)),
                "mmap+mlock" => Some((true, false)),
                "mlock" => Some((true, true)),
                "none" => Some((false, true)),
                _ => None,
            }
            .map(|m| (p.mlock, p.no_mmap) = m),
            "-fitt" | "--fit-target" => set(&mut p.fit_target, v),
            "-ts" | "--tensor-split" => text(&mut p.tensor_split, v),
            "-mg" | "--main-gpu" => set(&mut p.main_gpu, v),
            "-mm" | "--mmproj" => text(&mut p.mmproj, v),
            "-md" | "--model-draft" | "--spec-draft-model" => text(&mut p.draft_model, v),
            "--draft" | "--draft-n" | "--draft-max" | "--spec-draft-n-max" => set(&mut p.draft_max, v),
            "--draft-min" | "--draft-n-min" | "--spec-draft-n-min" => set(&mut p.draft_min, v),
            "-rea" | "--reasoning" => match v {
                "off" => Some(Thinking::Off),
                "auto" => Some(Thinking::Default),
                _ => None,
            }
            .map(|t| p.thinking = t),
            "--reasoning-budget" => match v {
                "0" => Some(Thinking::Off),
                "-1" => Some(Thinking::Default),
                _ => None,
            }
            .map(|t| p.thinking = t),
            "--temp" | "--temperature" => set(&mut p.temperature, v),
            "--top-k" => set(&mut p.top_k, v),
            "--top-p" => set(&mut p.top_p, v),
            "--min-p" => set(&mut p.min_p, v),
            "--repeat-penalty" => set(&mut p.repeat_penalty, v),
            "--spec-type" => text(&mut p.spec_type, v),
            "--moe-cache-mib" => set(&mut p.moe_cache_mib, v),
            "--cache-ram" => set(&mut p.cache_ram_mib, v),
            _ => None,
        };
        // Anvil adds this level itself, so its own command line comes back without it.
        if matches!(flag.as_str(), "-lv" | "--verbosity" | "--log-verbosity") && v == "4" {
            continue;
        }
        if known.is_none() {
            raw.extend([flag, value]);
        }
    }

    // A profile's context is per slot; the command's is the total the slots share out.
    p.context = total.map(|t| match p.parallel {
        Some(n) if n > 1 => {
            let each = t / u64::from(n);
            notes.push(if pooled_context(&raw) {
                format!("{n} slots share one pool of {t} tokens, and one request can use all of it. Anvil's Context field counts per slot, so it says {each}.")
            } else {
                format!("{n} slots share {t} tokens of context, so each one gets {each}.")
            });
            each
        }
        _ => t,
    });
    // Unset, a profile's V cache follows the K cache; llama-server's stays at f16.
    if p.kv_cache.is_some() && p.kv_cache_v.is_none() {
        p.kv_cache_v = Some("f16".into());
    }
    // The draft limits reach the command line only with something that drafts.
    let mtp = p.spec_type.as_deref().is_some_and(|t| t.split(',').any(|x| x.trim() == "draft-mtp"));
    if p.draft().is_none() && !mtp {
        for (flag, n) in [("--spec-draft-n-max", p.draft_max.take()), ("--spec-draft-n-min", p.draft_min.take())] {
            if let Some(n) = n {
                raw.extend([flag.into(), n.to_string()]);
            }
        }
    }
    // Anvil binds 127.0.0.1 itself; any other address stays, for `validate` to judge.
    let lan = host.filter(|h| !matches!(h.as_str(), "127.0.0.1" | "localhost"));
    if let Some(h) = &lan {
        raw.extend(["--host".into(), h.clone()]);
    }
    // Something else may rely on this address or key, so the profile keeps its own server.
    let keyed = raw.iter().any(|a| ["--api-key", "--api-key-file"].iter().any(|k| a == k || a.starts_with(&format!("{k}="))));
    p.own_server = p.port.is_some() || lan.is_some() || keyed;
    if p.own_server {
        if let Some(a) = &alias {
            raw.extend(["--alias".into(), a.clone()]);
        }
        notes.push("It keeps a server of its own, at the address the command uses. Turn off Own server to load it into Anvil's llama.cpp router instead.".into());
    }
    if let Some(h) = network_host(&raw) {
        notes.push(format!("--host {h} opens the server to the network without a key. Remove it from the raw arguments, or add --api-key, before saving."));
    }
    let shell_vars = |v: &str| v.starts_with('$') || v.contains("${") || (v.matches('%').count() >= 2 && !v.contains(' '));
    let paths = [Some(p.model.as_str()), p.mmproj.as_deref(), p.draft_model.as_deref()];
    for v in paths.into_iter().flatten().chain(raw.iter().map(String::as_str)).filter(|v| shell_vars(v)) {
        notes.push(format!("{v} holds a shell variable, which Anvil does not fill in. Write the value instead."));
    }
    p.name = match (&alias, p.model.is_empty()) {
        (Some(a), _) => name_from(a),
        (None, false) => name_from(&p.model),
        (None, true) => "imported".into(),
    };
    p.args = raw;
    let problems = p.validate();
    Ok(CommandImport { profile: p, notes, problems })
}

/// One pool of context for every slot: a single request may use all of it.
pub(crate) fn pooled_context(args: &[String]) -> bool {
    args.iter().any(|a| a == "-kvu" || a == "--kv-unified")
}

fn is_kv(v: &str) -> bool {
    KV_CACHE_TYPES.iter().any(|t| t.eq_ignore_ascii_case(v))
}

/// Flags this module reads that always come with a value.
fn takes_value(flag: &str) -> bool {
    const FLAGS: &[&str] = &[
        "-m", "--model", "-hf", "-hfr", "--hf-repo", "-a", "--alias", "-c", "--ctx-size", "-np", "--parallel", "-ngl", "--gpu-layers", "--n-gpu-layers",
        "--host", "--port", "-ctk", "--cache-type-k", "-ctv", "--cache-type-v", "-ncmoe", "--n-cpu-moe", "-b", "--batch-size", "-ub", "--ubatch-size",
        "-t", "--threads", "-tb", "--threads-batch", "-lm", "--load-mode", "-fitt", "--fit-target", "-ts", "--tensor-split", "-mg", "--main-gpu",
        "-mm", "--mmproj", "-md", "--model-draft", "--spec-draft-model", "--draft", "--draft-n", "--draft-max", "--spec-draft-n-max", "--draft-min",
        "--draft-n-min", "--spec-draft-n-min", "-rea", "--reasoning", "--reasoning-budget", "--temp", "--temperature", "--top-k", "--top-p", "--min-p",
        "--repeat-penalty", "--spec-type", "--moe-cache-mib", "--cache-ram", "-lv", "--verbosity", "--log-verbosity",
    ];
    FLAGS.contains(&flag)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(cmd: &str) -> CommandImport {
        from_command(cmd, Some(Path::new("/home/me"))).unwrap()
    }

    #[test]
    fn a_command_becomes_fields_and_leaves_the_rest_raw() {
        let r = read("llama-server -m /models/Qwen3.6-35B-A3B-Q4_K_M.gguf -c 65536 -ngl 99 -fa on -ctk q8_0 -ctv q8_0 --n-cpu-moe 12 -b 4096 -ub 1024 --jinja --no-warmup --top-nsigma 1.5 --temp 0.7");
        let p = &r.profile;
        assert_eq!((p.name.as_str(), p.model.as_str()), ("Qwen3.6-35B-A3B-Q4_K_M", "/models/Qwen3.6-35B-A3B-Q4_K_M.gguf"));
        assert_eq!((p.context, p.parallel, p.gpu_layers.clone()), (Some(65536), None, GpuLayers::Count(99)));
        assert_eq!((p.flash_attention, p.kv_cache.as_deref(), p.kv_v()), (Some(true), Some("q8_0"), Some("q8_0")));
        assert_eq!((p.cpu_moe.clone(), p.batch, p.ubatch, p.temperature), (Some(CpuMoe::Layers(12)), Some(4096), Some(1024), Some(0.7)));
        assert_eq!(p.args, ["--no-warmup", "--top-nsigma", "1.5"]);
        assert_eq!(p.thinking, Thinking::Default, "the command did not turn thinking off");
        assert!(!p.own_server);
        assert!(r.notes.is_empty(), "{:?}", r.notes);
        assert!(p.validate().is_empty());
    }

    #[test]
    fn context_is_shared_out_between_the_slots() {
        let r = read("llama-server -m a.gguf --ctx-size 32768 --parallel 4");
        assert_eq!((r.profile.context, r.profile.parallel, r.profile.total_context()), (Some(8192), Some(4), Some(32768)));
        assert_eq!(r.notes, ["4 slots share 32768 tokens of context, so each one gets 8192."]);
        let pooled = read("llama-server -m a.gguf -c 32768 -np 4 -kvu");
        assert_eq!((pooled.profile.total_context(), pooled.profile.args.len()), (Some(32768), 1));
        assert!(pooled.notes[0].contains("one pool of 32768"), "{:?}", pooled.notes);
        // 0 and -1 are llama.cpp's own way to say "you decide".
        let auto = read("llama-server -m a.gguf -c 0 -np -1").profile;
        assert_eq!((auto.context, auto.parallel), (None, None));
    }

    #[test]
    fn shells_continue_lines_each_in_their_own_way() {
        for text in [
            "$ CUDA_VISIBLE_DEVICES=1 ./build/bin/llama-server \\\n  -m ~/models/a.gguf \\\n  -c 8192 2>&1 | tee log.txt",
            "# my server\nenv CUDA_VISIBLE_DEVICES=1 llama-server -m ~/models/a.gguf -c 8192 &",
            "$env:CUDA_VISIBLE_DEVICES=\"1\"; & \"C:\\Program Files\\llama.cpp\\llama-server.exe\" `\n -m ~/models/a.gguf `\n --ctx-size=8192",
            "set CUDA_VISIBLE_DEVICES=1 && llama-server.exe ^\n -m ~/models/a.gguf ^\n -c 8192",
        ] {
            let p = read(text).profile;
            assert_eq!(p.env.get("CUDA_VISIBLE_DEVICES").map(String::as_str), Some("1"), "{text}");
            assert_eq!(p.model, Path::new("/home/me").join("models/a.gguf").to_string_lossy(), "{text}");
            assert_eq!((p.context, p.args.len()), (Some(8192), 0), "{text}");
        }
        let r = read("cd /opt && llama-server -m a.gguf > log.txt");
        assert_eq!(r.notes, ["Left out what comes before llama-server: cd /opt", "Left out what comes after the command: \">\" log.txt"]);
        let r = read("/opt/llama.cpp/llama-server -m a.gguf");
        assert_eq!(r.notes, ["Anvil starts the llama.cpp build chosen on the Engines page, not /opt/llama.cpp/llama-server."]);
        // No space before the mark either.
        assert_eq!(read("llama-server -m a.gguf\\\n  -c 8192\\\n  --no-warmup").profile.args, ["--no-warmup"]);
    }

    #[test]
    fn an_address_or_a_key_keeps_a_server_of_its_own() {
        let p = read("llama-server -m a.gguf --port 8081 --host 127.0.0.1 --alias my/model:1").profile;
        assert!(p.own_server);
        assert_eq!((p.port, p.name.as_str()), (Some(8081), "model-1"));
        assert_eq!(p.args, ["--alias", "my/model:1"], "tools ask that server for this id");
        let open = read("llama-server -m a.gguf --host 0.0.0.0");
        assert_eq!(open.profile.args, ["--host", "0.0.0.0"]);
        assert!(open.notes.iter().any(|n| n.contains("without a key")), "{:?}", open.notes);
        assert!(!open.profile.validate().is_empty());
        let keyed = read("llama-server -m a.gguf --host 0.0.0.0 --api-key secret").profile;
        assert!(keyed.own_server && keyed.validate().is_empty());
    }

    #[test]
    fn a_v_cache_the_command_leaves_alone_stays_f16() {
        assert_eq!(read("llama-server -m a.gguf -ctk q8_0").profile.kv_v(), Some("f16"));
    }

    #[test]
    fn a_value_no_field_can_hold_stays_raw() {
        let p = read("llama-server -m a.gguf --fit-target 1024,2048 --reasoning on -ctk q9_9 --cache-ram -1 -np 2 --draft-max 8 --spec-type ngram-mod").profile;
        assert_eq!(p.args, ["--fit-target", "1024,2048", "--reasoning", "on", "-ctk", "q9_9", "--cache-ram", "-1", "--spec-draft-n-max", "8"]);
        assert_eq!((p.parallel, p.spec_type.as_deref()), (Some(2), Some("ngram-mod")));
    }

    #[test]
    fn says_what_it_cannot_take_over() {
        let err = |t: &str| from_command(t, None).unwrap_err().to_string();
        assert!(err("").contains("paste a llama-server command"));
        assert!(err("ollama run qwen3").contains("paste a llama-server command"));
        assert!(err("llama-server -m").contains("-m has no value"));
        assert!(err("llama-server -m \"a.gguf").contains("unclosed double quote"));
        assert!(err("llama-server --models-preset x.ini").contains("router"));
        let hf = read("llama-server -hf org/repo:Q4_K_M");
        assert_eq!((hf.profile.model.as_str(), hf.profile.name.as_str(), hf.profile.args.len()), ("", "imported", 0));
        assert!(hf.notes[0].contains("Models page"));
        assert!(read("llama-server -m $MODEL").notes[0].contains("shell variable"));
    }

    #[test]
    fn names_are_ones_a_profile_can_have() {
        for (from, name) in [("/m/Big-00001-of-00003.gguf", "Big"), ("C:\\m\\My Model (v2).GGUF", "My-Model--v2"), ("con", "imported"), ("日本", "imported"), ("one-of-us", "one-of-us")] {
            assert_eq!(name_from(from), name);
        }
    }

    /// What Anvil writes, it reads back: the same command comes out again.
    #[test]
    fn round_trips_every_field_anvil_writes() {
        let full = Profile {
            name: "full".into(),
            model: "/m/a.gguf".into(),
            context: Some(16384),
            parallel: Some(2),
            gpu_layers: GpuLayers::Count(20),
            kv_cache: Some("q8_0".into()),
            kv_cache_v: Some("q4_0".into()),
            flash_attention: Some(true),
            thinking: Thinking::Off,
            port: Some(8080),
            temperature: Some(0.6),
            cpu_moe: Some(CpuMoe::All),
            batch: Some(2048),
            ubatch: Some(512),
            threads: Some(8),
            threads_batch: Some(16),
            mlock: true,
            no_mmap: true,
            draft_model: Some("/m/d.gguf".into()),
            draft_max: Some(16),
            draft_min: Some(2),
            spec_type: Some("draft-simple".into()),
            moe_cache_mib: Some(1024),
            cache_ram_mib: Some(4096),
            fit_target: Some(512),
            tensor_split: Some("3,1".into()),
            main_gpu: Some(1),
            mmproj: Some("/m/p.gguf".into()),
            top_k: Some(20),
            top_p: Some(0.9),
            min_p: Some(0.05),
            repeat_penalty: Some(1.1),
            args: vec!["--no-warmup".into(), "--chat-template-kwargs".into(), "{\"a b\": 1}".into()],
            own_server: true,
            ..Profile::default()
        };
        let old = crate::engines::flags::LlamaNames { spec_draft: false, load_mode: false, reasoning_switch: false, trace_log: false };
        for args in [full.llama_server_args("/m/a.gguf"), full.llama_server_args_with("/m/a.gguf", old)] {
            let line = args.iter().map(|a| quote_arg(a)).collect::<Vec<_>>().join(" ");
            let mut back = read(&format!("llama-server {line}")).profile;
            back.name = full.name.clone();
            assert_eq!(back, full);
        }
    }

    /// Every spelling the editor knows as a field's flag is read into a field, not left raw.
    #[test]
    fn knows_every_spelling_the_editor_does() {
        for (spellings, field) in crate::profiles::managed_flags(EngineKind::LlamaCpp) {
            for flag in *spellings {
                if *field == "log level" {
                    continue;
                }
                let alone = matches!(*flag, "-cmoe" | "--cpu-moe" | "--mlock" | "--no-mmap" | "--mmap");
                let value = match *field {
                    "KV cache" => "q8_0",
                    "thinking" if *flag == "--reasoning-budget" => "0",
                    "thinking" => "off",
                    "flash attention" => "on",
                    "host" => "127.0.0.1",
                    "lock in RAM and memory map" => "mlock",
                    _ => "1",
                };
                let tail = if alone { String::new() } else { format!(" {value}") };
                let p = read(&format!("llama-server --model a.gguf -md d.gguf {flag}{tail}")).profile;
                assert!(p.args.is_empty(), "{flag} stayed raw: {:?}", p.args);
            }
        }
    }
}
