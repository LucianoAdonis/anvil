//! Ready-to-use settings that point other tools at a local engine: Claude Code, OpenCode,
//! Continue, Aider, Cline, Roo Code, Zed, Open WebUI, and plain curl / OpenAI SDK snippets.
//!
//! Everything here is pure: `render(tool, &endpoint)` turns an endpoint (base URL, model id, key,
//! context, thinking) into files, environment variables and notes. `write_config` is the one
//! function that touches the disk, and it only writes the exact path the user picked: a JSON file
//! is merged into what is already there, anything it replaces is backed up first, and a file that
//! already holds the same content is left alone.
//!
//! Formats were checked against each tool's documentation on 2026-11-30 (URLs in `ToolInfo::docs`)
//! and, for Claude Code, OpenCode and Cline, against the setups Strata 0.2.21 prints with
//! `strata connect <app> --output json` (tested by its maker with Claude Code 2.1.302,
//! opencode 2.2.3 and Cline 3.17).

pub mod target;

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::engines::EngineKind;
use crate::profiles::Thinking;
use crate::{Error, Result};

/// The server a tool should talk to.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Endpoint {
    pub engine: EngineKind,
    /// Server root, e.g. `http://127.0.0.1:1234`. A trailing `/` or `/v1` is ignored.
    pub base_url: String,
    /// The model id the server reports (`/v1/models`).
    pub model: String,
    /// Only needed when the server checks one. `None` uses a harmless placeholder.
    #[serde(default)]
    pub api_key: Option<String>,
    /// Context the model is loaded with, per request (tokens). `None` = 32768.
    #[serde(default)]
    pub context: Option<u64>,
    /// Longest answer to ask for. `None` = a quarter of the context, at most 8192.
    #[serde(default)]
    pub max_output: Option<u64>,
    #[serde(default)]
    pub thinking: Thinking,
}

pub const DEFAULT_CONTEXT: u64 = 32_768;

impl Endpoint {
    /// Server root without a trailing slash or `/v1` (what Claude Code wants).
    pub fn root(&self) -> String {
        let mut s = self.base_url.trim().trim_end_matches('/').to_string();
        if s.ends_with("/v1") {
            s.truncate(s.len() - 3);
        }
        s.trim_end_matches('/').to_string()
    }

    /// What Claude Code takes as `ANTHROPIC_BASE_URL`: the root, except on Magnitude, whose
    /// Anthropic API has a path of its own.
    pub fn anthropic_url(&self) -> String {
        let own = (self.engine == EngineKind::Magnitude).then(|| crate::engines::magnitude::anthropic_base(&self.base_url)).flatten();
        own.unwrap_or_else(|| self.root())
    }

    /// OpenAI-compatible base URL (`<root>/v1`).
    pub fn openai_url(&self) -> String {
        format!("{}/v1", self.root())
    }

    /// The key to send. Local engines accept any text unless they were started with a key.
    pub fn key(&self) -> String {
        match self.api_key.as_deref().map(str::trim) {
            Some(k) if !k.is_empty() => k.to_string(),
            _ => placeholder_key(self.engine).to_string(),
        }
    }

    pub fn context(&self) -> u64 {
        self.context.filter(|c| *c > 0).unwrap_or(DEFAULT_CONTEXT)
    }

    pub fn max_output(&self) -> u64 {
        self.max_output.filter(|m| *m > 0).unwrap_or_else(|| (self.context() / 4).clamp(512, 8192).min(self.context() / 2))
    }

    /// Context left for the prompt once the answer has room.
    pub fn max_input(&self) -> u64 {
        self.context().saturating_sub(self.max_output())
    }

    /// Fields to merge into an OpenAI chat request for the chosen thinking state (same as
    /// `Profile::request_overrides`, without temperature).
    pub fn thinking_body(&self) -> Value {
        let t = match self.thinking {
            Thinking::Off => "off",
            Thinking::On => "on",
            Thinking::Default => "default",
        };
        let mut body = crate::chat::thinking_overrides(t, false);
        crate::engines::magnitude::fit_body(&self.base_url, &mut body);
        body
    }

    fn engine_name(&self) -> &'static str {
        self.engine.display_name()
    }
}

/// Placeholder key per engine (the values the engines' own guides use).
pub fn placeholder_key(engine: EngineKind) -> &'static str {
    match engine {
        EngineKind::LmStudio => "lm-studio",
        EngineKind::Ollama => "ollama",
        EngineKind::Strata => "strata-local",
        EngineKind::Lemonade => "lemonade",
        EngineKind::KoboldCpp => "koboldcpp",
        _ => "local",
    }
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[serde(rename_all = "kebab-case")]
pub enum Tool {
    ClaudeCode,
    #[serde(rename = "opencode")]
    OpenCode,
    Continue,
    Aider,
    Cline,
    RooCode,
    Zed,
    OpenWebui,
    Curl,
    Python,
    Typescript,
}

pub const ALL_TOOLS: [Tool; 11] = [
    Tool::ClaudeCode,
    Tool::OpenCode,
    Tool::Continue,
    Tool::Aider,
    Tool::Cline,
    Tool::RooCode,
    Tool::Zed,
    Tool::OpenWebui,
    Tool::Curl,
    Tool::Python,
    Tool::Typescript,
];

/// Which API a tool speaks to the server.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Protocol {
    /// `POST /v1/messages`
    Anthropic,
    /// `POST /v1/chat/completions`
    Openai,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ToolInfo {
    pub id: Tool,
    pub name: String,
    /// One line for the tool card.
    pub tagline: String,
    /// Two letters for the icon tile.
    pub monogram: String,
    pub color: String,
    pub protocol: Protocol,
    /// Where the format was checked.
    pub docs: Vec<String>,
    /// The id `strata connect` knows this tool by, when it has a tested setup for it.
    pub strata_harness: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct GeneratedFile {
    /// Where the file usually lives (`~` is the home folder). Only a hint: the user picks the path.
    pub path_hint: String,
    /// `json`, `yaml`, `bash`, `powershell`, `python`, `typescript`, `text`.
    pub language: String,
    pub content: String,
    /// True when saving should merge into an existing JSON object instead of replacing the file.
    pub merge: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct EnvVar {
    pub name: String,
    pub value: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Integration {
    pub tool: Tool,
    pub title: String,
    pub files: Vec<GeneratedFile>,
    pub env: Vec<EnvVar>,
    /// Caveats and steps, as sentences.
    pub notes: Vec<String>,
    /// A command to try it, when there is one.
    pub run: Option<String>,
}

fn s(v: &str) -> String {
    v.to_string()
}

pub fn tool_info(tool: Tool) -> ToolInfo {
    let (name, tagline, mono, color, protocol, docs, harness): (&str, &str, &str, &str, Protocol, &[&str], Option<&str>) = match tool {
        Tool::ClaudeCode => (
            "Claude Code",
            "Anthropic's coding agent, through the engine's /v1/messages endpoint",
            "CC",
            "#d97757",
            Protocol::Anthropic,
            &[
                "https://code.claude.com/docs/en/settings",
                "https://code.claude.com/docs/en/env-vars",
                "https://code.claude.com/docs/en/llm-gateway",
                "https://lmstudio.ai/docs/integrations/claude-code",
                "https://docs.ollama.com/integrations/claude-code",
            ],
            Some("claude-code"),
        ),
        Tool::OpenCode => (
            "OpenCode",
            "Terminal coding agent with a custom OpenAI-compatible provider",
            "OC",
            "#4f7cff",
            Protocol::Openai,
            &["https://opencode.ai/docs/providers/", "https://opencode.ai/docs/config/", "https://opencode.ai/docs/migrate-v1/"],
            Some("opencode"),
        ),
        Tool::Continue => (
            "Continue",
            "VS Code and JetBrains assistant, one model entry in config.yaml",
            "Co",
            "#2fb3a1",
            Protocol::Openai,
            &["https://docs.continue.dev/reference", "https://docs.continue.dev/customize/model-providers/top-level/lmstudio"],
            None,
        ),
        Tool::Aider => (
            "Aider",
            "Pair programming in the terminal, .aider.conf.yml plus model metadata",
            "Ai",
            "#14b014",
            Protocol::Openai,
            &["https://aider.chat/docs/llms/openai-compat.html", "https://aider.chat/docs/config/aider_conf.html", "https://aider.chat/docs/config/adv-model-settings.html"],
            None,
        ),
        Tool::Cline => (
            "Cline",
            "VS Code agent, OpenAI Compatible provider",
            "Cl",
            "#8a63d2",
            Protocol::Openai,
            &["https://docs.cline.bot/provider-config/openai-compatible", "https://docs.cline.bot/running-models-locally/overview.md"],
            Some("cline"),
        ),
        Tool::RooCode => (
            "Roo Code",
            "VS Code agent, OpenAI Compatible provider profile",
            "Ro",
            "#c2410c",
            Protocol::Openai,
            &["https://roocodeinc.github.io/Roo-Code/providers/openai-compatible", "https://roocodeinc.github.io/Roo-Code/features/settings-management"],
            None,
        ),
        Tool::Zed => (
            "Zed",
            "Editor agent panel, language_models in settings.json",
            "Ze",
            "#0751cf",
            Protocol::Openai,
            &["https://zed.dev/docs/ai/use-a-local-model", "https://zed.dev/docs/ai/use-api-access"],
            None,
        ),
        Tool::OpenWebui => (
            "Open WebUI",
            "Self-hosted chat UI, one OpenAI connection",
            "OW",
            "#6b7280",
            Protocol::Openai,
            &["https://docs.openwebui.com/reference/env-configuration", "https://docs.openwebui.com/getting-started/quick-start/connect-a-provider/starting-with-openai-compatible/"],
            None,
        ),
        Tool::Curl => ("curl", "One request from any shell, to check the server answers", "$_", "#334155", Protocol::Openai, &[], None),
        Tool::Python => (
            "Python (OpenAI SDK)",
            "The official openai package with base_url",
            "Py",
            "#3776ab",
            Protocol::Openai,
            &["https://github.com/openai/openai-python"],
            None,
        ),
        Tool::Typescript => (
            "TypeScript (OpenAI SDK)",
            "The official openai package with baseURL",
            "TS",
            "#3178c6",
            Protocol::Openai,
            &["https://github.com/openai/openai-node"],
            None,
        ),
    };
    ToolInfo {
        id: tool,
        name: s(name),
        tagline: s(tagline),
        monogram: s(mono),
        color: s(color),
        protocol,
        docs: docs.iter().map(|d| s(d)).collect(),
        strata_harness: harness.map(s),
    }
}

pub fn tools() -> Vec<ToolInfo> {
    ALL_TOOLS.iter().map(|t| tool_info(*t)).collect()
}

fn env(name: &str, value: impl Into<String>) -> EnvVar {
    EnvVar { name: s(name), value: value.into() }
}

fn pretty(v: &Value) -> String {
    serde_json::to_string_pretty(v).unwrap_or_default()
}

/// Quote one literal argument. Model identifiers and keys can come from another process.
fn posix_arg(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

fn powershell_arg(value: &str) -> String {
    // PowerShell recognizes typographic single quotes as delimiters too.
    let mut quoted = String::from("'");
    for ch in value.chars() {
        if matches!(ch, '\'' | '\u{2018}' | '\u{2019}' | '\u{201a}' | '\u{201b}') {
            quoted.push(ch);
        }
        quoted.push(ch);
    }
    quoted.push('\'');
    quoted
}

/// Literal environment assignments. Use only fixed commands after the assignments.
pub fn shell_files(vars: &[EnvVar], then: Option<&str>) -> Vec<GeneratedFile> {
    let mut bash: Vec<String> = vars.iter().map(|v| format!("export {}={}", v.name, posix_arg(&v.value))).collect();
    let mut ps: Vec<String> = vars.iter().map(|v| format!("$env:{} = {}", v.name, powershell_arg(&v.value))).collect();
    if let Some(cmd) = then {
        bash.push(s(cmd));
        ps.push(s(cmd));
    }
    vec![
        GeneratedFile { path_hint: s("bash / zsh"), language: s("bash"), content: bash.join("\n") + "\n", merge: false },
        GeneratedFile { path_hint: s("PowerShell"), language: s("powershell"), content: ps.join("\n") + "\n", merge: false },
    ]
}

fn thinking_note(ep: &Endpoint) -> String {
    match ep.thinking {
        Thinking::Off => s("Thinking is off: on the reference PC an extraction job ran about 4 times faster with it off at similar accuracy. Turn it on only for problems that need reasoning."),
        Thinking::On => s("Thinking is on: answers start later and spend tokens on hidden reasoning. For extraction-type jobs it was about 4 times slower on the reference PC."),
        Thinking::Default => s("Thinking is left to the model. Qwen3-family models think by default, which made extraction jobs about 4 times slower on the reference PC."),
    }
}

/// Generate the setup for one tool.
pub fn render(tool: Tool, ep: &Endpoint) -> Integration {
    match tool {
        Tool::ClaudeCode => claude_code(ep),
        Tool::OpenCode => opencode(ep),
        Tool::Continue => continue_dev(ep),
        Tool::Aider => aider(ep),
        Tool::Cline => cline(ep),
        Tool::RooCode => roo(ep),
        Tool::Zed => zed(ep),
        Tool::OpenWebui => open_webui(ep),
        Tool::Curl => curl(ep),
        Tool::Python => python(ep),
        Tool::Typescript => typescript(ep),
    }
}

/// Engines with an Anthropic-compatible `/v1/messages` endpoint (LM Studio, Ollama, Strata, and
/// llama-server builds that list the Anthropic Messages API). Checked in each project's source
/// on 2026-11-30: KoboldCpp, llamafile, llama-swap (proxied to its upstream), vLLM (since
/// 0.11.1), SGLang, text-generation-webui, Jan, LocalAI and Lemonade serve it. TabbyAPI, GPT4All
/// and the released `mlx_lm.server` do not; Msty Studio is not documented, so it counts as no.
pub fn speaks_anthropic(engine: EngineKind) -> bool {
    !matches!(engine, EngineKind::OpenAiCompatible | EngineKind::TabbyApi | EngineKind::Gpt4All | EngineKind::MlxLm | EngineKind::Msty)
}

fn claude_code(ep: &Endpoint) -> Integration {
    let m = ep.model.clone();
    let mut vars = vec![
        env("ANTHROPIC_BASE_URL", ep.anthropic_url()),
        env("ANTHROPIC_AUTH_TOKEN", ep.key()),
        env("ANTHROPIC_MODEL", m.clone()),
        env("ANTHROPIC_DEFAULT_OPUS_MODEL", m.clone()),
        env("ANTHROPIC_DEFAULT_SONNET_MODEL", m.clone()),
        env("ANTHROPIC_DEFAULT_HAIKU_MODEL", m.clone()),
        env("ANTHROPIC_DEFAULT_FABLE_MODEL", m.clone()),
        env("CLAUDE_CODE_SUBAGENT_MODEL", m.clone()),
        // A model named in an agent definition otherwise wins over CLAUDE_CODE_SUBAGENT_MODEL.
        env("CLAUDE_CODE_SUBAGENT_MODEL_FORCE", "1"),
        env("CLAUDE_CODE_MAX_CONTEXT_TOKENS", ep.context().to_string()),
        env("CLAUDE_CODE_MAX_OUTPUT_TOKENS", ep.max_output().to_string()),
        env("CLAUDE_CODE_ATTRIBUTION_HEADER", "0"),
        env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1"),
        env("API_TIMEOUT_MS", "1200000"),
    ];
    let small = ep.context() < 65_536;
    if small {
        vars.push(env("CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT", "1"));
    }
    let block: serde_json::Map<String, Value> = vars.iter().map(|v| (v.name.clone(), Value::String(v.value.clone()))).collect();
    let settings = json!({ "env": block });
    let mut files = vec![GeneratedFile {
        path_hint: s(".claude/settings.local.json"),
        language: s("json"),
        content: pretty(&settings),
        merge: true,
    }];
    files.extend(shell_files(&vars, Some("claude")));

    let mut notes = vec![
        s("ANTHROPIC_BASE_URL is the server root without /v1: Claude Code adds /v1/messages itself."),
        s("Put the env block in .claude/settings.local.json (one project, not committed) or ~/.claude/settings.json (every session). A value in a settings env block wins over the same variable in the shell."),
        s("CLAUDE_CODE_MAX_CONTEXT_TOKENS matters: Claude Code does not know a local model's window, assumes a large one and then never compacts in time."),
        format!(
            "Claude Code sends a long system prompt with many tools. Load the model with at least 32K context per request; LM Studio's guide recommends more than 25K and Ollama's 64K or more.{}",
            if small {
                " At this context CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT=1 sends a shorter system prompt and keeps the tools, hooks, MCP servers and CLAUDE.md. For a very small context, claude --bare (or CLAUDE_CODE_SIMPLE=1) also drops CLAUDE.md, hooks, skills, subagents, project MCP servers and background tasks, so the model loses the repository's context."
            } else {
                ""
            }
        ),
        s("Anthropic does not support routing Claude Code to non-Claude models through a gateway. It works, but quality depends on how well the model calls tools."),
        s("Qwen chat templates can stop a long session with \"System message must be at the beginning\": Claude Code adds system messages mid-conversation. Fix: use a template that merges every system message into the first one (Anvil can make one from the model file; see Tolerant template)."),
        thinking_note(ep),
    ];
    match ep.engine {
        EngineKind::LmStudio => notes.push(s("LM Studio serves /v1/messages on the same port as its OpenAI API. Turn thinking off in the model's settings in LM Studio; Claude Code cannot do it per request.")),
        EngineKind::Strata => notes.push(s("Strata: set \"anthropic_thinking\": \"on_request\" in the model's run config so Claude Code's short helper requests do not spend their room thinking. `strata connect claude-code --check` tests the running server.")),
        EngineKind::Ollama => notes.push(s("Ollama: `ollama launch claude` does the same setup. Raise the context (OLLAMA_CONTEXT_LENGTH or the model's num_ctx); Ollama's default is small.")),
        EngineKind::LlamaCpp => notes.push(s("llama-server: needs a build that lists the Anthropic Messages API and --jinja. Pass the tolerant template with --chat-template-file.")),
        EngineKind::OpenAiCompatible => notes.push(s("This server did not identify itself. Claude Code needs /v1/messages; if it only serves /v1/chat/completions, use a tool that speaks the OpenAI API instead.")),
        other => notes.push(more_claude_note(other)),
    }
    Integration { tool: Tool::ClaudeCode, title: format!("Claude Code on {}", ep.engine_name()), files, env: vars, notes, run: Some(s("claude")) }
}

fn opencode(ep: &Endpoint) -> Integration {
    let provider_id = format!("anvil-{}", engine_slug(ep.engine));
    let mut model = json!({
        "modelID": ep.model,
        "name": format!("{} ({}, local)", ep.model, ep.engine_name()),
        "capabilities": { "tools": true, "input": ["text"], "output": ["text"] },
        "limit": { "context": ep.context(), "input": ep.max_input(), "output": ep.max_output() }
    });
    let body = ep.thinking_body();
    if body.as_object().is_some_and(|o| !o.is_empty()) {
        model["variants"] = json!([{ "id": "anvil", "body": body }]);
    }
    let cfg = json!({
        "$schema": "https://opencode.ai/config.json",
        "model": format!("{provider_id}/{}", "local"),
        "providers": {
            provider_id.clone(): {
                "name": format!("{} (Anvil)", ep.engine_name()),
                "package": "@opencode/ai/providers/openai-compatible",
                "settings": { "baseURL": ep.openai_url(), "apiKey": ep.key() },
                "models": { "local": model }
            }
        }
    });
    Integration {
        tool: Tool::OpenCode,
        title: format!("OpenCode on {}", ep.engine_name()),
        files: vec![GeneratedFile { path_hint: s("~/.config/opencode/opencode.json"), language: s("json"), content: pretty(&cfg), merge: true }],
        env: vec![],
        notes: vec![
            s("This is OpenCode's current config shape (providers / package / settings). Older versions use provider / npm / options; never mix the two inside one provider."),
            s("limit.context and limit.input matter: without them OpenCode assumes 200K and never compacts."),
            s("A project opencode.json overrides the global one in ~/.config/opencode/."),
            s("The first start downloads the provider package from npm once."),
            thinking_note(ep),
        ],
        run: Some(s("opencode")),
    }
}

fn engine_slug(e: EngineKind) -> &'static str {
    match e {
        EngineKind::Strata => "strata",
        EngineKind::LmStudio => "lmstudio",
        EngineKind::LlamaCpp => "llamacpp",
        EngineKind::Ollama => "ollama",
        EngineKind::OpenAiCompatible => "openai",
        EngineKind::KoboldCpp => "koboldcpp",
        EngineKind::Llamafile => "llamafile",
        EngineKind::LlamaSwap => "llamaswap",
        EngineKind::Vllm => "vllm",
        EngineKind::Sglang => "sglang",
        EngineKind::TabbyApi => "tabbyapi",
        EngineKind::TextGen => "textgen",
        EngineKind::Jan => "jan",
        EngineKind::LocalAi => "localai",
        EngineKind::Gpt4All => "gpt4all",
        EngineKind::Msty => "msty",
        EngineKind::Lemonade => "lemonade",
        EngineKind::MlxLm => "mlxlm",
        EngineKind::Basalt => "basalt",
        EngineKind::MistralRs => "mistralrs",
        EngineKind::DockerModelRunner => "dmr",
        EngineKind::Magnitude => "magnitude",
    }
}

/// The Claude Code note for the engines added after the first four.
fn more_claude_note(engine: EngineKind) -> String {
    let t = match engine {
        EngineKind::KoboldCpp => "KoboldCpp serves /v1/messages next to its OpenAI and KoboldAI APIs. Raise --contextsize; its default is 16384.",
        EngineKind::Llamafile => "llamafile is llama-server: it serves /v1/messages. Anvil starts it with --jinja.",
        EngineKind::LlamaSwap => "llama-swap passes /v1/messages to the llama-server it starts for the model; that server needs --jinja in its cmd.",
        EngineKind::Vllm => "vLLM serves /v1/messages since 0.11.1. Start it with --max-model-len large enough for Claude Code's prompt.",
        EngineKind::Sglang => "SGLang serves /v1/messages. Start it with --context-length large enough for Claude Code's prompt.",
        EngineKind::TextGen => "text-generation-webui serves /v1/messages when started with --api; it accepts the key as x-api-key.",
        EngineKind::Jan => "Jan's Local API Server serves /v1/messages (it converts to chat completions when the model's engine has none).",
        EngineKind::LocalAi => "LocalAI serves /v1/messages. Set the model's context_size in its YAML config.",
        EngineKind::Lemonade => "Lemonade serves /v1/messages and reports fields it could not convert in the X-Lemonade-Warning header.",
        EngineKind::TabbyApi => "TabbyAPI has no /v1/messages; Claude Code cannot use it directly. Pick a tool that speaks the OpenAI API.",
        EngineKind::Gpt4All => "GPT4All's server has no /v1/messages; Claude Code cannot use it directly. Pick a tool that speaks the OpenAI API.",
        EngineKind::MlxLm => "The released mlx_lm.server has no /v1/messages; Claude Code cannot use it directly. Pick a tool that speaks the OpenAI API.",
        EngineKind::Magnitude => "Magnitude serves the Anthropic API under /inference/anthropic, which is the address above. Its own Connections page can set Claude Code up too; use one or the other.",
        EngineKind::Msty => "Msty Studio does not document /v1/messages; if Claude Code fails, use a tool that speaks the OpenAI API.",
        _ => "",
    };
    t.to_string()
}

/// YAML string: always double-quoted with JSON escaping, which YAML accepts.
fn yq(v: &str) -> String {
    serde_json::to_string(v).unwrap_or_else(|_| format!("\"{v}\""))
}

fn continue_dev(ep: &Endpoint) -> Integration {
    let (provider, base) = match ep.engine {
        EngineKind::LmStudio => ("lmstudio", ep.openai_url()),
        EngineKind::Ollama => ("ollama", ep.root()),
        _ => ("openai", ep.openai_url()),
    };
    let mut y = format!(
        "name: Anvil local models\nversion: 0.0.1\nschema: v1\nmodels:\n  - name: {name}\n    provider: {provider}\n    model: {model}\n    apiBase: {base}\n    apiKey: {key}\n    roles:\n      - chat\n      - edit\n      - apply\n    capabilities:\n      - tool_use\n    defaultCompletionOptions:\n      contextLength: {ctx}\n      maxTokens: {out}\n",
        name = yq(&format!("{} ({})", ep.model, ep.engine_name())),
        model = yq(&ep.model),
        base = yq(&base),
        key = yq(&ep.key()),
        ctx = ep.context(),
        out = ep.max_output(),
    );
    let body = ep.thinking_body();
    if let Some(o) = body.as_object().filter(|o| !o.is_empty()) {
        y.push_str("    requestOptions:\n      extraBodyProperties:\n");
        for (k, v) in o {
            match v {
                Value::Object(inner) => {
                    y.push_str(&format!("        {k}:\n"));
                    for (ik, iv) in inner {
                        y.push_str(&format!("          {ik}: {iv}\n"));
                    }
                }
                other => y.push_str(&format!("        {k}: {other}\n")),
            }
        }
    }
    Integration {
        tool: Tool::Continue,
        title: format!("Continue on {}", ep.engine_name()),
        files: vec![GeneratedFile { path_hint: s("~/.continue/config.yaml"), language: s("yaml"), content: y, merge: false }],
        env: vec![],
        notes: vec![
            s("If you already have a config.yaml, copy only the entry under models: into it; saving replaces the file (Anvil keeps a backup)."),
            s("Add autocomplete to roles only for a small, fast model; a 30B model is too slow for tab completion."),
            s("requestOptions.extraBodyProperties is merged into every request; it carries the thinking switch."),
            thinking_note(ep),
        ],
        run: None,
    }
}

fn aider(ep: &Endpoint) -> Integration {
    let name = format!("openai/{}", ep.model);
    let mut conf = format!(
        "model: {}\nopenai-api-base: {}\nopenai-api-key: {}\nmodel-metadata-file: .aider.model.metadata.json\nmodel-settings-file: .aider.model.settings.yml\n",
        yq(&name),
        yq(&ep.openai_url()),
        yq(&ep.key())
    );
    conf.push_str("# Uncomment for a weak model too (commit messages, summaries):\n# weak-model: ");
    conf.push_str(&yq(&name));
    conf.push('\n');
    let meta = json!({
        name.clone(): {
            "max_input_tokens": ep.max_input(),
            "max_output_tokens": ep.max_output(),
            "max_tokens": ep.max_output(),
            "input_cost_per_token": 0,
            "output_cost_per_token": 0,
            "litellm_provider": "openai",
            "mode": "chat"
        }
    });
    let mut settings = format!("- name: {}\n  edit_format: diff\n  use_repo_map: true\n", yq(&name));
    if let Some(o) = ep.thinking_body().as_object().filter(|o| !o.is_empty()) {
        settings.push_str("  extra_params:\n");
        settings.push_str(&format!("    extra_body: {}\n", Value::Object(o.clone())));
    }
    let vars = vec![env("OPENAI_API_BASE", ep.openai_url()), env("OPENAI_API_KEY", ep.key())];
    let mut files = vec![
        GeneratedFile { path_hint: s(".aider.conf.yml"), language: s("yaml"), content: conf, merge: false },
        GeneratedFile { path_hint: s(".aider.model.metadata.json"), language: s("json"), content: pretty(&meta), merge: true },
        GeneratedFile { path_hint: s(".aider.model.settings.yml"), language: s("yaml"), content: settings, merge: false },
    ];
    let mut shells = shell_files(&vars, None);
    shells[0].content.push_str(&format!("aider --model {}\n", posix_arg(&name)));
    shells[1].content.push_str(&format!("aider --model {}\n", powershell_arg(&name)));
    files.extend(shells);
    Integration {
        tool: Tool::Aider,
        title: format!("Aider on {}", ep.engine_name()),
        files,
        env: vars,
        notes: vec![
            s("Aider reads .aider.conf.yml from your home folder, the git root and the current folder; the last one wins. Keep the three files together in the repo root."),
            s("The openai/ prefix tells Aider to use the OpenAI-compatible API at openai-api-base."),
            s("The metadata file tells Aider the context size; without it Aider warns about an unknown model and cannot size the repo map."),
            thinking_note(ep),
        ],
        run: Some(s("aider")),
    }
}

fn openai_compat_ui_notes(ep: &Endpoint) -> Vec<String> {
    vec![
        format!("Base URL: {}", ep.openai_url()),
        format!("API Key: {} (any text; the local server does not check it unless it was started with a key)", ep.key()),
        format!("Model ID: {}", ep.model),
        format!("Context Window: {}  Max Output Tokens: {}", ep.context(), ep.max_output()),
    ]
}

fn cline(ep: &Endpoint) -> Integration {
    let v = json!({
        "apiProvider": "openai",
        "openAiBaseUrl": ep.openai_url(),
        "openAiApiKey": ep.key(),
        "openAiModelId": ep.model,
        "openAiModelInfo": {
            "maxTokens": ep.max_output(),
            "contextWindow": ep.context(),
            "supportsImages": false,
            "supportsPromptCache": false,
            "inputPrice": 0,
            "outputPrice": 0
        }
    });
    let mut notes = vec![s("In Cline's settings pick API Provider \"OpenAI Compatible\" and fill in:")];
    notes.extend(openai_compat_ui_notes(ep));
    notes.push(s("Turn on Use Compact Prompt for local models (Cline's own advice); the full prompt is large."));
    notes.push(s("The JSON holds the same values under Cline's internal names (as Strata's tested setup writes them). Cline does not document importing it; use it as a reference or with the Cline CLI (cline auth)."));
    notes.push(thinking_note(ep));
    Integration {
        tool: Tool::Cline,
        title: format!("Cline on {}", ep.engine_name()),
        files: vec![GeneratedFile { path_hint: s("cline-provider.json"), language: s("json"), content: pretty(&v), merge: false }],
        env: vec![],
        notes,
        run: None,
    }
}

fn roo(ep: &Endpoint) -> Integration {
    let mut notes = vec![s("In Roo Code: Settings > Providers > API Provider \"OpenAI Compatible\", then fill in:")];
    notes.extend(openai_compat_ui_notes(ep));
    notes.push(s("The model must call tools natively (OpenAI style); Qwen3 and recent coder models do."));
    notes.push(s("Roo's settings export format is not documented, so Anvil gives the values instead of an import file."));
    notes.push(thinking_note(ep));
    Integration {
        tool: Tool::RooCode,
        title: format!("Roo Code on {}", ep.engine_name()),
        files: vec![],
        env: vec![],
        notes,
        run: None,
    }
}

/// Where Zed keeps its user settings: `%APPDATA%\Zed` on Windows, `~/.config/zed` elsewhere.
pub fn zed_settings_hint(os: crate::tools::clients::TargetOs) -> &'static str {
    match os {
        crate::tools::clients::TargetOs::Windows => "~/AppData/Roaming/Zed/settings.json",
        _ => "~/.config/zed/settings.json",
    }
}

fn zed(ep: &Endpoint) -> Integration {
    let (cfg, key_var) = match ep.engine {
        EngineKind::Ollama => (
            json!({ "language_models": { "ollama": { "api_url": ep.root(), "context_window": ep.context() } } }),
            None,
        ),
        _ => {
            let id = format!("anvil-{}", engine_slug(ep.engine));
            let var = format!("{}_API_KEY", id.to_uppercase().replace('-', "_"));
            (
                json!({ "language_models": { "openai_compatible": { id: {
                    "api_url": ep.openai_url(),
                    "available_models": [{
                        "name": ep.model,
                        "display_name": format!("{} ({})", ep.model, ep.engine_name()),
                        "max_tokens": ep.context(),
                        "max_output_tokens": ep.max_output(),
                        "capabilities": { "tools": true, "images": false, "parallel_tool_calls": false, "prompt_cache_key": false }
                    }]
                } } } }),
                Some(var),
            )
        }
    };
    let vars: Vec<EnvVar> = key_var.iter().map(|k| env(k, ep.key())).collect();
    let mut notes = vec![
        s("Zed keeps API keys out of settings.json: give the key in the Agent panel's settings or as the environment variable below."),
        s("max_tokens is the context window; max_output_tokens is the longest answer."),
        s("Settings file: Zed > Settings > Open Settings (zed: open settings). Saving merges this into it; a file with comments (Zed starts one with them) is left alone, so copy the block in by hand."),
    ];
    if ep.engine == EngineKind::Ollama {
        notes.push(s("Zed sends num_ctx to Ollama; without context_window it uses 4096."));
    }
    notes.push(thinking_note(ep));
    Integration {
        tool: Tool::Zed,
        title: format!("Zed on {}", ep.engine_name()),
        files: vec![GeneratedFile { path_hint: s(zed_settings_hint(crate::tools::clients::TargetOs::current())), language: s("json"), content: pretty(&cfg), merge: true }],
        env: vars,
        notes,
        run: None,
    }
}

/// `http://127.0.0.1:1234/v1` as seen from inside a Docker container.
pub fn docker_host_url(url: &str) -> String {
    let Ok(mut parsed) = reqwest::Url::parse(url) else { return url.to_string() };
    if matches!(parsed.host_str(), Some("127.0.0.1" | "localhost" | "[::1]")) && parsed.set_host(Some("host.docker.internal")).is_ok() {
        parsed.to_string()
    } else {
        url.to_string()
    }
}

fn open_webui(ep: &Endpoint) -> Integration {
    let docker = docker_host_url(&ep.openai_url());
    let vars = vec![env("OPENAI_API_BASE_URLS", docker.clone()), env("OPENAI_API_KEYS", ep.key())];
    let compose = format!(
        "docker run -d -p 127.0.0.1:3000:8080 --add-host=host.docker.internal:host-gateway -e OPENAI_API_BASE_URLS={} -e OPENAI_API_KEYS={} -v open-webui:/app/backend/data --name open-webui ghcr.io/open-webui/open-webui:main\n",
        posix_arg(&docker), posix_arg(&ep.key())
    );
    Integration {
        tool: Tool::OpenWebui,
        title: format!("Open WebUI on {}", ep.engine_name()),
        files: vec![GeneratedFile { path_hint: s("docker run"), language: s("bash"), content: compose, merge: false }],
        env: vars,
        notes: vec![
            format!("In the app: Admin Settings > Connections > OpenAI API > Add Connection. URL {} (or {} when Open WebUI runs in Docker), API Key {}, Model IDs {}.", ep.openai_url(), docker, ep.key(), ep.model),
            s("OPENAI_API_BASE_URLS and OPENAI_API_KEYS take several values separated by semicolons."),
            s("These variables only seed the first start: after that the values saved in Open WebUI's database win, unless ENABLE_PERSISTENT_CONFIG=False."),
            s("The engine must listen on an address the container can reach; 127.0.0.1 inside the container is the container itself."),
        ],
        run: None,
    }
}

fn chat_body(ep: &Endpoint) -> Value {
    let mut body = json!({
        "model": ep.model,
        "messages": [{ "role": "user", "content": "Say hello in five words." }],
        "max_tokens": ep.max_output().min(64)
    });
    if let (Some(b), Some(extra)) = (body.as_object_mut(), ep.thinking_body().as_object()) {
        for (k, v) in extra {
            b.insert(k.clone(), v.clone());
        }
    }
    body
}

fn curl(ep: &Endpoint) -> Integration {
    let body = serde_json::to_string(&chat_body(ep)).unwrap_or_default();
    let url = format!("{}/chat/completions", ep.openai_url());
    let bash = format!(
        "curl --globoff {} \\\n  -H \"Content-Type: application/json\" \\\n  -H {} \\\n  -d {}\n",
        posix_arg(&url),
        posix_arg(&format!("Authorization: Bearer {}", ep.key())),
        posix_arg(&body)
    );
    let ps = format!(
        "$body = {}\nInvoke-RestMethod -Uri {} -Method Post -ContentType \"application/json\" -Headers @{{ Authorization = {} }} -Body $body\n",
        powershell_arg(&body),
        powershell_arg(&url),
        powershell_arg(&format!("Bearer {}", ep.key()))
    );
    Integration {
        tool: Tool::Curl,
        title: format!("One request to {}", ep.engine_name()),
        files: vec![
            GeneratedFile { path_hint: s("bash / zsh"), language: s("bash"), content: bash, merge: false },
            GeneratedFile { path_hint: s("PowerShell"), language: s("powershell"), content: ps, merge: false },
            GeneratedFile { path_hint: s("list models"), language: s("bash"), content: format!("curl --globoff {}\n", posix_arg(&format!("{}/models", ep.openai_url()))), merge: false },
        ],
        env: vec![],
        notes: vec![s("On Windows, curl.exe in PowerShell mangles single-quoted JSON; use the PowerShell version."), thinking_note(ep)],
        run: None,
    }
}

fn python(ep: &Endpoint) -> Integration {
    let extra = ep.thinking_body();
    let extra_line = if extra.as_object().is_some_and(|o| !o.is_empty()) {
        format!("    extra_body={},\n", py_literal(&extra))
    } else {
        String::new()
    };
    let code = format!(
        "from openai import OpenAI\n\nclient = OpenAI(base_url={}, api_key={})\n\nreply = client.chat.completions.create(\n    model={},\n    messages=[{{\"role\": \"user\", \"content\": \"Say hello in five words.\"}}],\n    max_tokens={},\n{}\
)\nprint(reply.choices[0].message.content)\n",
        yq(&ep.openai_url()),
        yq(&ep.key()),
        yq(&ep.model),
        ep.max_output().min(1024),
        extra_line
    );
    Integration {
        tool: Tool::Python,
        title: format!("Python on {}", ep.engine_name()),
        files: vec![GeneratedFile { path_hint: s("hello_local.py"), language: s("python"), content: code, merge: false }],
        env: vec![env("OPENAI_BASE_URL", ep.openai_url()), env("OPENAI_API_KEY", ep.key())],
        notes: vec![
            s("pip install openai. The SDK also reads OPENAI_BASE_URL and OPENAI_API_KEY, so existing code can switch with two variables."),
            s("extra_body carries fields the OpenAI API does not define (the thinking switch)."),
            match ep.engine {
                EngineKind::LmStudio => s("For JSON output pass response_format={\"type\": \"json_schema\", ...}: LM Studio enforces the schema by grammar."),
                EngineKind::Strata => s("Strata 0.2.21 did not hold answers to a JSON schema in testing: validate every answer and retry."),
                _ => s("Check whether the engine enforces response_format JSON schemas before relying on it; validate the answer either way."),
            },
        ],
        run: Some(s("python hello_local.py")),
    }
}

/// JSON to a Python literal (true/false/null spelled the Python way).
fn py_literal(v: &Value) -> String {
    match v {
        Value::Null => s("None"),
        Value::Bool(b) => s(if *b { "True" } else { "False" }),
        Value::Number(n) => n.to_string(),
        Value::String(x) => serde_json::to_string(x).unwrap_or_default(),
        Value::Array(a) => format!("[{}]", a.iter().map(py_literal).collect::<Vec<_>>().join(", ")),
        Value::Object(o) => format!(
            "{{{}}}",
            o.iter().map(|(k, v)| format!("{}: {}", serde_json::to_string(k).unwrap_or_default(), py_literal(v))).collect::<Vec<_>>().join(", ")
        ),
    }
}

fn typescript(ep: &Endpoint) -> Integration {
    let extra = ep.thinking_body();
    let spread = if extra.as_object().is_some_and(|o| !o.is_empty()) {
        format!("  // Not in the OpenAI types: the thinking switch for local engines.\n  ...({} as Record<string, unknown>),\n", serde_json::to_string(&extra).unwrap_or_default())
    } else {
        String::new()
    };
    let code = format!(
        "import OpenAI from \"openai\";\n\nconst client = new OpenAI({{ baseURL: {}, apiKey: {} }});\n\nconst reply = await client.chat.completions.create({{\n  model: {},\n  messages: [{{ role: \"user\", content: \"Say hello in five words.\" }}],\n  max_tokens: {},\n{}}});\nconsole.log(reply.choices[0].message.content);\n",
        yq(&ep.openai_url()),
        yq(&ep.key()),
        yq(&ep.model),
        ep.max_output().min(1024),
        spread
    );
    Integration {
        tool: Tool::Typescript,
        title: format!("TypeScript on {}", ep.engine_name()),
        files: vec![GeneratedFile { path_hint: s("hello-local.mts"), language: s("typescript"), content: code, merge: false }],
        env: vec![env("OPENAI_BASE_URL", ep.openai_url()), env("OPENAI_API_KEY", ep.key())],
        notes: vec![s("npm install openai. baseURL defaults to OPENAI_BASE_URL, so existing code can switch with two variables."), thinking_note(ep)],
        run: Some(s("npx tsx hello-local.mts")),
    }
}

// ---------------------------------------------------------------------------------------------
// Strata's own setups (`strata connect <app> --output json`), read-only.

/// Parse `strata connect <harness> --output json` into an `Integration` for `tool`.
/// Shape: `{"ok": true, "title", "env": {..}, "limits": [..], "run", "files": [{"path","kind","merge","text"}]}`.
pub fn parse_strata_connect(tool: Tool, json_text: &str) -> Result<Integration> {
    let v: Value = serde_json::from_str(json_text)?;
    if v.get("ok").and_then(Value::as_bool) != Some(true) {
        let msg = v.get("error").or_else(|| v.get("message")).and_then(Value::as_str).unwrap_or("strata connect failed");
        return Err(Error::Parse(msg.to_string()));
    }
    let title = v.get("title").and_then(Value::as_str).unwrap_or("Strata setup");
    let env_vars = v
        .get("env")
        .and_then(Value::as_object)
        .map(|o| o.iter().map(|(k, val)| env(k, val.as_str().map(String::from).unwrap_or_else(|| val.to_string()))).collect())
        .unwrap_or_default();
    let files = v
        .get("files")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|f| {
                    Some(GeneratedFile {
                        path_hint: f.get("path")?.as_str()?.to_string(),
                        language: f.get("kind").and_then(Value::as_str).unwrap_or("text").to_string(),
                        content: f.get("text")?.as_str()?.to_string(),
                        merge: f.get("merge").and_then(Value::as_bool).unwrap_or(false),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let mut notes: Vec<String> = v
        .get("limits")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
        .unwrap_or_default();
    if let Some(t) = v.get("vendor_tested").or_else(|| v.get("tested")).and_then(Value::as_str) {
        notes.push(format!("Strata's maker tested this setup with {t}."));
    }
    let run = v.get("run").and_then(Value::as_str).filter(|r| !r.is_empty()).map(String::from);
    Ok(Integration { tool, title: format!("{title} (from strata connect)"), files, env: env_vars, notes, run })
}

// ---------------------------------------------------------------------------------------------
// A tolerant chat template for Claude Code.

/// Patch a Qwen-style Jinja chat template so system messages after the first are merged into
/// the opening system block instead of raising "System message must be at the beginning".
///
/// Claude Code sends system messages mid-conversation; Qwen3.x templates raise on them. The patch:
/// 1. collects the text of every system message into `sysns.text` before the first output,
/// 2. renders that text where the template rendered `messages[0]`'s system content,
/// 3. drops the raise for later system messages.
///
/// Returns `None` when the template does not contain the pieces this patch knows (it then needs a
/// hand edit). Verified on 2026-11-30 with llama.cpp b11541's `/apply-template`: the original
/// Qwen3.6 template raised on a mid-conversation system message; the patched one rendered both
/// system texts in the first block, and a request with tools still rendered the tools block.
pub fn tolerant_template(template: &str) -> Option<String> {
    let nl = if template.contains("\r\n") { "\r\n" } else { "\n" };
    let t = template.replace("\r\n", "\n");
    let raise = "{{- raise_exception('System message must be at the beginning.') }}";
    if !t.contains(raise) {
        return None;
    }
    let bs = "\\";
    let merge = [
        "{#- Anvil: merge every system message (Claude Code sends some mid-conversation) into one block. #}".to_string(),
        "{%- set sysns = namespace(text='') %}".into(),
        "{%- for m in messages %}".into(),
        "    {%- if m.role == 'system' %}".into(),
        "        {%- set c = render_content(m.content, false, true)|trim %}".into(),
        "        {%- if c and sysns.text %}".into(),
        format!("            {{%- set sysns.text = sysns.text + '{bs}n{bs}n' + c %}}"),
        "        {%- elif c %}".into(),
        "            {%- set sysns.text = c %}".into(),
        "        {%- endif %}".into(),
        "    {%- endif %}".into(),
        "{%- endfor %}".into(),
        String::new(),
    ]
    .join("\n");
    let old_tools = [
        "    {%- if messages[0].role == 'system' %}".to_string(),
        "        {%- set content = render_content(messages[0].content, false, true)|trim %}".into(),
        "        {%- if content %}".into(),
        format!("            {{{{- '{bs}n{bs}n' + content }}}}"),
        "        {%- endif %}".into(),
        "    {%- endif %}".into(),
    ]
    .join("\n");
    let new_tools = ["    {%- if sysns.text %}".to_string(), format!("        {{{{- '{bs}n{bs}n' + sysns.text }}}}"), "    {%- endif %}".into()].join("\n");
    let old_plain = [
        "    {%- if messages[0].role == 'system' %}".to_string(),
        "        {%- set content = render_content(messages[0].content, false, true)|trim %}".into(),
        format!("        {{{{- '<|im_start|>system{bs}n' + content + '<|im_end|>{bs}n' }}}}"),
        "    {%- endif %}".into(),
    ]
    .join("\n");
    let new_plain = [
        "    {%- if sysns.text %}".to_string(),
        format!("        {{{{- '<|im_start|>system{bs}n' + sysns.text + '<|im_end|>{bs}n' }}}}"),
        "    {%- endif %}".into(),
    ]
    .join("\n");
    let old_raise = ["        {%- if not loop.first %}", "            {{- raise_exception('System message must be at the beginning.') }}", "        {%- endif %}"].join("\n");
    let new_raise = "        {#- Anvil: every system message was merged into the first system block. #}";
    let anchor = "{%- if tools and tools is iterable and tools is not mapping %}";

    let mut out = t.clone();
    for (old, new) in [(old_tools.as_str(), new_tools.as_str()), (old_plain.as_str(), new_plain.as_str()), (old_raise.as_str(), new_raise)] {
        if out.matches(old).count() != 1 {
            return None;
        }
        out = out.replacen(old, new, 1);
    }
    if out.matches(anchor).count() != 1 {
        return None;
    }
    out = out.replacen(anchor, &format!("{merge}{anchor}"), 1);
    Some(if nl == "\r\n" { out.replace('\n', "\r\n") } else { out })
}

// ---------------------------------------------------------------------------------------------
// Writing a file the user picked.

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct WriteOutcome {
    pub path: String,
    /// Where the previous file was copied before it was replaced.
    pub backup: Option<String>,
    /// The file already held exactly this content: nothing was written.
    pub unchanged: bool,
    /// The new content was merged into an existing JSON object.
    pub merged: bool,
}

/// Expand a leading `~` to `home`.
pub fn expand_home(path: &str, home: &Path) -> PathBuf {
    if path == "~" {
        return home.to_path_buf();
    }
    if let Some(rest) = path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\")) {
        return home.join(rest);
    }
    PathBuf::from(path)
}

/// Deep-merge `add` into `base`: objects merge key by key, anything else in `add` replaces.
pub fn merge_json(base: &mut Value, add: &Value) {
    match (base, add) {
        (Value::Object(b), Value::Object(a)) => {
            for (k, v) in a {
                match b.get_mut(k) {
                    Some(existing) if existing.is_object() && v.is_object() => merge_json(existing, v),
                    _ => {
                        b.insert(k.clone(), v.clone());
                    }
                }
            }
        }
        (b, a) => *b = a.clone(),
    }
}

/// The first free backup name: `<file>.anvil-backup`, then `<file>.anvil-backup-2`, ...
pub fn backup_path(path: &Path) -> PathBuf {
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "file".into());
    let first = path.with_file_name(format!("{name}.anvil-backup"));
    if !first.exists() {
        return first;
    }
    (2..)
        .map(|i| path.with_file_name(format!("{name}.anvil-backup-{i}")))
        .find(|p| !p.exists())
        .expect("a free backup name")
}

/// JSON with comments (JSONC, as Zed and OpenCode write it) as plain JSON: `//` and `/* */`
/// comments and trailing commas removed, strings left alone. Also says whether there were
/// comments, which a rewrite would lose.
pub fn strip_jsonc(text: &str) -> (String, bool) {
    let b = text.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(b.len());
    let mut comments = false;
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'"' => {
                let start = i;
                i += 1;
                while i < b.len() && b[i] != b'"' {
                    i += if b[i] == b'\\' { 2 } else { 1 };
                }
                i = (i + 1).min(b.len());
                out.extend_from_slice(&b[start..i]);
            }
            b'/' if b.get(i + 1) == Some(&b'/') => {
                comments = true;
                while i < b.len() && b[i] != b'\n' {
                    i += 1;
                }
            }
            b'/' if b.get(i + 1) == Some(&b'*') => {
                comments = true;
                i += 2;
                while i < b.len() && !(b[i] == b'*' && b.get(i + 1) == Some(&b'/')) {
                    i += 1;
                }
                i = (i + 2).min(b.len());
            }
            b'}' | b']' => {
                // A trailing comma before the closing bracket.
                let end = out.iter().rposition(|c| !c.is_ascii_whitespace());
                if let Some(e) = end.filter(|e| out[*e] == b',') {
                    out.remove(e);
                }
                out.push(b[i]);
                i += 1;
            }
            c => {
                out.push(c);
                i += 1;
            }
        }
    }
    (String::from_utf8_lossy(&out).into_owned(), comments)
}

/// Write `file` to exactly `path` (which the user chose).
/// - The folder must already exist; nothing is created outside it.
/// - A mergeable JSON file is merged into the existing JSON object (existing keys the new content
///   does not mention are kept). An existing file that is not a JSON object is left alone (error),
///   and so is one with comments (JSONC), since rewriting it would drop them: the user copies the
///   block in by hand. Trailing commas are accepted.
/// - When the result equals what is on disk, nothing is written (`unchanged`).
/// - Otherwise an existing file is copied to a backup first, then replaced.
pub fn write_config(path: &Path, file: &GeneratedFile) -> Result<WriteOutcome> {
    if path.as_os_str().is_empty() {
        return Err(Error::Invalid("choose a file to save to".into()));
    }
    if path.is_dir() {
        return Err(Error::Invalid(format!("{} is a folder; choose a file", path.display())));
    }
    let parent = path.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
    if !parent.is_dir() {
        return Err(Error::Invalid(format!("folder {} does not exist", parent.display())));
    }
    let existing = match std::fs::read_to_string(path) {
        Ok(t) => Some(t),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.into()),
    };
    let mut merged = false;
    let mut content = file.content.clone();
    if let (true, Some(old)) = (file.merge && file.language == "json", existing.as_deref()) {
        if !old.trim().is_empty() {
            let (plain, comments) = strip_jsonc(old);
            let mut base: Value = serde_json::from_str(&plain)
                .map_err(|e| Error::Invalid(format!("{} is not valid JSON ({e}); it was not changed", path.display())))?;
            if comments {
                return Err(Error::Invalid(format!(
                    "{} has comments, which saving would remove, so it was not changed. Copy the block above into it by hand.",
                    path.display()
                )));
            }
            if !base.is_object() {
                return Err(Error::Invalid(format!("{} does not hold a JSON object; it was not changed", path.display())));
            }
            let add: Value = serde_json::from_str(&file.content)?;
            merge_json(&mut base, &add);
            content = serde_json::to_string_pretty(&base)? + "\n";
            merged = true;
        }
    }
    if existing.as_deref() == Some(content.as_str()) {
        return Ok(WriteOutcome { path: path.display().to_string(), backup: None, unchanged: true, merged });
    }
    let backup = match existing {
        Some(_) => {
            let b = backup_path(path);
            std::fs::copy(path, &b)?;
            Some(b.display().to_string())
        }
        None => None,
    };
    let tmp = path.with_file_name(format!(".{}.anvil-tmp", path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()));
    std::fs::write(&tmp, content.as_bytes())?;
    std::fs::rename(&tmp, path)?;
    Ok(WriteOutcome { path: path.display().to_string(), backup, unchanged: false, merged })
}

/// The text written where a stored endpoint key belongs. Anvil never writes the key itself into
/// a generated file; the user pastes it, or points the tool at an environment variable.
pub fn stored_key_placeholder(engine: EngineKind) -> String {
    let name: String = engine.display_name().chars().map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_uppercase() } else { '-' }).collect();
    format!("PASTE-YOUR-{}-API-KEY", name.trim_matches('-'))
}

/// Render for an endpoint whose server has a key stored in Anvil: the files get a placeholder
/// (never the key) and a note says where to paste it.
pub fn render_with_stored_key(tool: Tool, endpoint: &Endpoint, has_stored_key: bool) -> Integration {
    let given = endpoint.api_key.as_deref().map(str::trim).filter(|k| !k.is_empty()).is_some();
    if !has_stored_key || given {
        return render(tool, endpoint);
    }
    let mut ep = endpoint.clone();
    let ph = stored_key_placeholder(endpoint.engine);
    ep.api_key = Some(ph.clone());
    let mut out = render(tool, &ep);
    out.notes.insert(0, format!("This server asks for an API key. Anvil keeps it in your OS credential store and does not write it into files: replace {ph} with the key (Engines > {} > API key shows which one is set).", endpoint.engine.display_name()));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lms() -> Endpoint {
        Endpoint {
            engine: EngineKind::LmStudio,
            base_url: "http://127.0.0.1:1234/v1/".into(),
            model: "qwen3.6-35b-a3b".into(),
            api_key: None,
            context: Some(65_536),
            max_output: None,
            thinking: Thinking::Off,
        }
    }

    fn file(r: &Integration, lang: &str) -> String {
        r.files.iter().find(|f| f.language == lang).unwrap_or_else(|| panic!("no {lang} file")).content.clone()
    }

    fn env_of<'a>(r: &'a Integration, name: &str) -> Option<&'a str> {
        r.env.iter().find(|e| e.name == name).map(|e| e.value.as_str())
    }

    #[test]
    fn endpoint_normalises_urls_and_defaults() {
        let e = lms();
        assert_eq!(e.root(), "http://127.0.0.1:1234");
        assert_eq!(e.openai_url(), "http://127.0.0.1:1234/v1");
        assert_eq!(e.key(), "lm-studio");
        assert_eq!(e.max_output(), 8192);
        assert_eq!(e.max_input(), 65_536 - 8192);
        let mut d = lms();
        d.base_url = "http://h:8080".into();
        d.context = None;
        d.api_key = Some("  ".into());
        d.engine = EngineKind::Strata;
        assert_eq!(d.openai_url(), "http://h:8080/v1");
        assert_eq!(d.context(), 32_768);
        assert_eq!(d.max_output(), 8192);
        assert_eq!(d.key(), "strata-local");
        d.context = Some(4096);
        assert_eq!(d.max_output(), 1024);
    }

    #[test]
    fn every_tool_has_info_and_renders() {
        let infos = tools();
        assert_eq!(infos.len(), ALL_TOOLS.len());
        for info in &infos {
            assert_eq!(info.monogram.chars().count(), 2, "{:?}", info.id);
            assert!(!info.tagline.contains('\u{2014}'), "no em dashes");
            let r = render(info.id, &lms());
            assert_eq!(r.tool, info.id);
            for f in &r.files {
                assert!(!f.content.contains('\u{2014}'));
                if f.language == "json" {
                    serde_json::from_str::<Value>(&f.content).unwrap_or_else(|e| panic!("{:?} json: {e}", info.id));
                }
            }
            for n in &r.notes {
                assert!(!n.contains('\u{2014}'), "{n}");
            }
        }
        let ids: Vec<String> = infos.iter().map(|i| serde_json::to_value(i.id).unwrap().as_str().unwrap().to_string()).collect();
        assert_eq!(ids, ["claude-code", "opencode", "continue", "aider", "cline", "roo-code", "zed", "open-webui", "curl", "python", "typescript"]);
    }

    #[test]
    fn added_engines_get_openai_base_urls_in_every_tool() {
        // Default port and the server root each engine is found at.
        let roots = [
            (EngineKind::KoboldCpp, "http://127.0.0.1:5001"),
            (EngineKind::Llamafile, "http://127.0.0.1:8080"),
            (EngineKind::LlamaSwap, "http://127.0.0.1:8080"),
            (EngineKind::MlxLm, "http://127.0.0.1:8080"),
            (EngineKind::Vllm, "http://127.0.0.1:8000"),
            (EngineKind::Sglang, "http://127.0.0.1:30000"),
            (EngineKind::TabbyApi, "http://127.0.0.1:5000"),
            (EngineKind::TextGen, "http://127.0.0.1:5000"),
            (EngineKind::Jan, "http://127.0.0.1:1337"),
            (EngineKind::LocalAi, "http://127.0.0.1:8080"),
            (EngineKind::Lemonade, "http://127.0.0.1:13305"),
            (EngineKind::Gpt4All, "http://127.0.0.1:4891"),
            (EngineKind::Msty, "http://127.0.0.1:11964"),
        ];
        for (engine, root) in roots {
            let ep = Endpoint { engine, base_url: format!("{root}/v1/"), model: "m".into(), ..lms() };
            assert_eq!(ep.root(), root);
            let v1 = format!("{root}/v1");
            assert_eq!(ep.openai_url(), v1);
            for tool in ALL_TOOLS {
                let r = render(tool, &ep);
                assert!(r.title.contains(engine.display_name()), "{tool:?} on {engine:?}");
                for n in &r.notes {
                    assert!(!n.is_empty() && !n.contains('\u{2014}'), "{engine:?} {tool:?}: {n:?}");
                }
                if tool == Tool::ClaudeCode {
                    assert_eq!(env_of(&r, "ANTHROPIC_BASE_URL"), Some(root), "Claude Code takes the root, without /v1");
                    continue;
                }
                let text: String = r.files.iter().map(|f| f.content.as_str()).chain(r.notes.iter().map(String::as_str)).collect::<Vec<_>>().join("\n");
                assert!(text.contains(&v1), "{tool:?} on {engine:?} points at {v1}");
                for f in r.files.iter().filter(|f| f.language == "json") {
                    serde_json::from_str::<Value>(&f.content).unwrap();
                }
            }
        }
        assert!(speaks_anthropic(EngineKind::Vllm));
        assert!(speaks_anthropic(EngineKind::KoboldCpp));
        assert!(!speaks_anthropic(EngineKind::TabbyApi));
        assert!(!speaks_anthropic(EngineKind::MlxLm));
        let cc = render(Tool::ClaudeCode, &Endpoint { engine: EngineKind::TabbyApi, ..lms() });
        assert!(cc.notes.iter().any(|n| n.contains("TabbyAPI has no /v1/messages")));
        assert_eq!(placeholder_key(EngineKind::Lemonade), "lemonade");
        assert_eq!(placeholder_key(EngineKind::Vllm), "local");
    }

    #[test]
    fn magnitude_has_its_own_anthropic_path_and_one_thinking_switch() {
        let ep = Endpoint { engine: EngineKind::Magnitude, base_url: "http://127.0.0.1:10100/inference".into(), model: "m".into(), ..lms() };
        let cc = render(Tool::ClaudeCode, &ep);
        assert_eq!(env_of(&cc, "ANTHROPIC_BASE_URL"), Some("http://127.0.0.1:10100/inference/anthropic"));
        assert_eq!(ep.openai_url(), "http://127.0.0.1:10100/inference/v1");
        let off = Endpoint { thinking: Thinking::Off, ..ep };
        assert_eq!(off.thinking_body(), json!({"reasoning_effort": "none"}));
    }

    #[test]
    fn claude_code_env_and_settings() {
        let r = render(Tool::ClaudeCode, &lms());
        assert_eq!(env_of(&r, "ANTHROPIC_BASE_URL"), Some("http://127.0.0.1:1234"), "no /v1 for Claude Code");
        assert_eq!(env_of(&r, "ANTHROPIC_AUTH_TOKEN"), Some("lm-studio"));
        assert_eq!(env_of(&r, "ANTHROPIC_MODEL"), Some("qwen3.6-35b-a3b"));
        assert_eq!(env_of(&r, "ANTHROPIC_DEFAULT_HAIKU_MODEL"), Some("qwen3.6-35b-a3b"));
        assert_eq!(env_of(&r, "CLAUDE_CODE_MAX_CONTEXT_TOKENS"), Some("65536"));
        assert_eq!(env_of(&r, "CLAUDE_CODE_MAX_OUTPUT_TOKENS"), Some("8192"));
        assert_eq!(env_of(&r, "CLAUDE_CODE_ATTRIBUTION_HEADER"), Some("0"));
        assert_eq!(env_of(&r, "ANTHROPIC_SMALL_FAST_MODEL"), None, "deprecated");
        assert_eq!(env_of(&r, "ANTHROPIC_DEFAULT_FABLE_MODEL"), Some("qwen3.6-35b-a3b"));
        assert_eq!(env_of(&r, "CLAUDE_CODE_SUBAGENT_MODEL_FORCE"), Some("1"));
        assert_eq!(env_of(&r, "CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT"), None, "64K is enough for the full prompt");
        let settings: Value = serde_json::from_str(&file(&r, "json")).unwrap();
        assert_eq!(settings["env"]["ANTHROPIC_BASE_URL"], "http://127.0.0.1:1234");
        assert!(settings["env"].as_object().unwrap().values().all(Value::is_string), "env values are strings");
        assert!(r.files[0].merge);
        assert!(file(&r, "powershell").contains("$env:ANTHROPIC_MODEL = 'qwen3.6-35b-a3b'"));
        assert!(file(&r, "bash").contains("export ANTHROPIC_BASE_URL='http://127.0.0.1:1234'"));
        assert!(r.notes.iter().any(|n| n.contains("System message must be at the beginning")));

        let mut small = lms();
        small.context = Some(32_768);
        small.engine = EngineKind::Strata;
        let r = render(Tool::ClaudeCode, &small);
        assert_eq!(env_of(&r, "CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT"), Some("1"));
        assert_eq!(env_of(&r, "CLAUDE_CODE_SIMPLE"), None, "bare mode drops CLAUDE.md, hooks and MCP");
        assert!(r.notes.iter().any(|n| n.contains("anthropic_thinking")));
    }

    #[test]
    fn opencode_provider() {
        let r = render(Tool::OpenCode, &lms());
        let v: Value = serde_json::from_str(&file(&r, "json")).unwrap();
        assert_eq!(v["$schema"], "https://opencode.ai/config.json");
        assert_eq!(v["model"], "anvil-lmstudio/local");
        let p = &v["providers"]["anvil-lmstudio"];
        assert_eq!(p["package"], "@opencode/ai/providers/openai-compatible");
        assert_eq!(p["settings"]["baseURL"], "http://127.0.0.1:1234/v1");
        let m = &p["models"]["local"];
        assert_eq!(m["modelID"], "qwen3.6-35b-a3b");
        assert_eq!(m["limit"]["context"], 65_536);
        assert_eq!(m["limit"]["input"], 65_536 - 8192);
        assert_eq!(m["variants"][0]["body"]["reasoning_effort"], "none");
        let mut d = lms();
        d.thinking = Thinking::Default;
        let v: Value = serde_json::from_str(&file(&render(Tool::OpenCode, &d), "json")).unwrap();
        assert!(v["providers"]["anvil-lmstudio"]["models"]["local"].get("variants").is_none());
    }

    #[test]
    fn continue_yaml() {
        let y = file(&render(Tool::Continue, &lms()), "yaml");
        assert!(y.starts_with("name: Anvil local models\nversion: 0.0.1\nschema: v1\nmodels:\n"));
        assert!(y.contains("    provider: lmstudio\n"));
        assert!(y.contains("    apiBase: \"http://127.0.0.1:1234/v1\"\n"));
        assert!(y.contains("      contextLength: 65536\n      maxTokens: 8192\n"));
        assert!(y.contains("    requestOptions:\n      extraBodyProperties:\n"));
        assert!(y.contains("        reasoning_effort: \"none\"\n"));
        assert!(y.contains("          enable_thinking: false\n"));
        let mut o = lms();
        o.engine = EngineKind::Ollama;
        o.base_url = "http://127.0.0.1:11434".into();
        let y = file(&render(Tool::Continue, &o), "yaml");
        assert!(y.contains("provider: ollama") && y.contains("apiBase: \"http://127.0.0.1:11434\"\n"), "Ollama takes no /v1");
        let mut l = lms();
        l.engine = EngineKind::LlamaCpp;
        assert!(file(&render(Tool::Continue, &l), "yaml").contains("provider: openai"));
    }

    #[test]
    fn aider_files() {
        let r = render(Tool::Aider, &lms());
        let conf = &r.files[0].content;
        assert!(conf.contains("model: \"openai/qwen3.6-35b-a3b\"\n"));
        assert!(conf.contains("openai-api-base: \"http://127.0.0.1:1234/v1\"\n"));
        let meta: Value = serde_json::from_str(&r.files[1].content).unwrap();
        assert_eq!(meta["openai/qwen3.6-35b-a3b"]["max_input_tokens"], 65_536 - 8192);
        assert_eq!(meta["openai/qwen3.6-35b-a3b"]["litellm_provider"], "openai");
        assert!(r.files[2].content.contains("extra_body: {\"chat_template_kwargs\":{\"enable_thinking\":false},\"reasoning_effort\":\"none\"}"));
        assert_eq!(env_of(&r, "OPENAI_API_BASE"), Some("http://127.0.0.1:1234/v1"));
    }

    #[test]
    fn cline_roo_zed_webui() {
        let v: Value = serde_json::from_str(&file(&render(Tool::Cline, &lms()), "json")).unwrap();
        assert_eq!(v["apiProvider"], "openai");
        assert_eq!(v["openAiBaseUrl"], "http://127.0.0.1:1234/v1");
        assert_eq!(v["openAiModelInfo"]["contextWindow"], 65_536);
        let roo = render(Tool::RooCode, &lms());
        assert!(roo.files.is_empty());
        assert!(roo.notes.iter().any(|n| n == "Model ID: qwen3.6-35b-a3b"));

        let z = render(Tool::Zed, &lms());
        let v: Value = serde_json::from_str(&file(&z, "json")).unwrap();
        let p = &v["language_models"]["openai_compatible"]["anvil-lmstudio"];
        assert_eq!(p["api_url"], "http://127.0.0.1:1234/v1");
        assert_eq!(p["available_models"][0]["max_tokens"], 65_536);
        assert_eq!(p["available_models"][0]["max_output_tokens"], 8192);
        assert!(!z.files[0].content.contains("lm-studio"), "no key in Zed settings");
        assert_eq!(env_of(&z, "ANVIL_LMSTUDIO_API_KEY"), Some("lm-studio"));
        let mut o = lms();
        o.engine = EngineKind::Ollama;
        let v: Value = serde_json::from_str(&file(&render(Tool::Zed, &o), "json")).unwrap();
        assert_eq!(v["language_models"]["ollama"]["context_window"], 65_536);

        let w = render(Tool::OpenWebui, &lms());
        assert_eq!(env_of(&w, "OPENAI_API_BASE_URLS"), Some("http://host.docker.internal:1234/v1"));
        assert_eq!(docker_host_url("http://localhost:8080/v1"), "http://host.docker.internal:8080/v1");
    }

    #[test]
    fn escaped_models_and_keys_stay_literal_across_renderers() {
        let mut ep = lms();
        ep.model = "a'b `price` + $model".into();
        ep.api_key = Some("key'with$chars".into());
        assert_eq!(posix_arg("a'b"), "'a'\\''b'");
        assert_eq!(powershell_arg("a'b"), "'a''b'");
        assert_eq!(powershell_arg("a’b"), "'a’’b'");
        for tool in [Tool::ClaudeCode, Tool::Aider, Tool::Curl] {
            let setup = render(tool, &ep);
            let sh = file(&setup, "bash");
            let ps = file(&setup, "powershell");
            assert!(sh.contains("a'\\''b `price` + $model"), "{sh}");
            assert!(ps.contains("a''b `price` + $model"), "{ps}");
            assert!(sh.contains("key'\\''with$chars"));
            assert!(ps.contains("key''with$chars"));
        }
        ep.model = "writer \"two\"\\small".into();
        for tool in [Tool::Python, Tool::Typescript] {
            let text = &render(tool, &ep).files[0].content;
            assert!(text.contains(r#""writer \"two\"\\small""#), "{text}");
        }
    }

    #[test]
    fn docker_mapping_only_changes_the_loopback_host_and_keeps_web_ui_local() {
        for url in ["http://localhost.example.org:4400/v1", "http://127.0.0.10/v1"] {
            assert_eq!(docker_host_url(url), url);
        }
        assert_eq!(docker_host_url("http://[::1]:4400/v1"), "http://host.docker.internal:4400/v1");
        let mut ep = lms();
        ep.api_key = Some("key$one".into());
        let cmd = file(&render(Tool::OpenWebui, &ep), "bash");
        assert!(cmd.contains("-p 127.0.0.1:3000:8080"));
        assert!(cmd.contains("OPENAI_API_KEYS='key$one'"));
    }

    #[test]
    fn snippets() {
        let c = render(Tool::Curl, &lms());
        assert!(c.files[0].content.contains("curl --globoff 'http://127.0.0.1:1234/v1/chat/completions'"));
        assert!(c.files[0].content.contains("\"reasoning_effort\":\"none\""));
        let p = file(&render(Tool::Python, &lms()), "python");
        assert!(p.contains("OpenAI(base_url=\"http://127.0.0.1:1234/v1\", api_key=\"lm-studio\")"));
        assert!(p.contains("extra_body={\"chat_template_kwargs\": {\"enable_thinking\": False}, \"reasoning_effort\": \"none\"}"));
        let t = file(&render(Tool::Typescript, &lms()), "typescript");
        assert!(t.contains("new OpenAI({ baseURL: \"http://127.0.0.1:1234/v1\", apiKey: \"lm-studio\" })"));
        let mut d = lms();
        d.thinking = Thinking::Default;
        assert!(!file(&render(Tool::Python, &d), "python").contains("extra_body"));
    }

    const STRATA: &str = r#"{"schema_version": 1, "ok": true, "harness": "cline", "title": "Cline", "env": {"A": "1"},
      "limits": ["Select 'OpenAI Compatible'."], "run": "", "vendor_tested": "Cline 3.17",
      "files": [{"path": "~/.cline/strata-provider.json", "kind": "json", "merge": true, "text": "{\"apiProvider\": \"openai\"}"}, {"path": "x"}]}"#;

    #[test]
    fn strata_connect_output() {
        let r = parse_strata_connect(Tool::Cline, STRATA).unwrap();
        assert_eq!(r.title, "Cline (from strata connect)");
        assert_eq!(r.env, vec![EnvVar { name: "A".into(), value: "1".into() }]);
        assert_eq!(r.files.len(), 1);
        assert!(r.files[0].merge);
        assert_eq!(r.run, None);
        assert_eq!(r.notes.last().unwrap(), "Strata's maker tested this setup with Cline 3.17.");
        assert!(parse_strata_connect(Tool::Cline, r#"{"ok": false, "error": "no launch"}"#).unwrap_err().to_string().contains("no launch"));
        assert!(parse_strata_connect(Tool::Cline, "nope").is_err());
    }

    const QWEN: &str = r#"{%- macro render_content(content, do_vision_count, is_system_content=false) %}{{- content }}{%- endmacro %}
{%- if tools and tools is iterable and tools is not mapping %}
    {{- '<|im_start|>system\n# Tools' }}
    {%- if messages[0].role == 'system' %}
        {%- set content = render_content(messages[0].content, false, true)|trim %}
        {%- if content %}
            {{- '\n\n' + content }}
        {%- endif %}
    {%- endif %}
    {{- '<|im_end|>\n' }}
{%- else %}
    {%- if messages[0].role == 'system' %}
        {%- set content = render_content(messages[0].content, false, true)|trim %}
        {{- '<|im_start|>system\n' + content + '<|im_end|>\n' }}
    {%- endif %}
{%- endif %}
{%- for message in messages %}
    {%- if message.role == "system" %}
        {%- if not loop.first %}
            {{- raise_exception('System message must be at the beginning.') }}
        {%- endif %}
    {%- endif %}
{%- endfor %}
"#;

    #[test]
    fn tolerant_template_patch() {
        let out = tolerant_template(QWEN).unwrap();
        assert!(!out.contains("raise_exception('System message must be at the beginning.')"));
        assert!(!out.contains("messages[0].role == 'system'"));
        assert_eq!(out.matches("sysns.text").count(), 8);
        assert!(out.contains("{%- set sysns.text = sysns.text + '\\n\\n' + c %}"));
        assert!(out.find("set sysns = namespace").unwrap() < out.find("{%- if tools and tools").unwrap());
        let crlf = tolerant_template(&QWEN.replace('\n', "\r\n")).unwrap();
        assert_eq!(crlf, out.replace('\n', "\r\n"));
        assert_eq!(tolerant_template("{{ messages }}"), None, "unknown template");
        assert_eq!(tolerant_template(&out), None, "already patched");
    }

    #[test]
    fn expand_and_merge() {
        let home = Path::new("/home/me");
        assert_eq!(expand_home("~/.claude/settings.json", home), home.join(".claude/settings.json"));
        assert_eq!(expand_home("C:/x.json", home), PathBuf::from("C:/x.json"));
        let mut a = json!({"env": {"KEEP": "1", "A": "old"}, "model": "x", "list": [1]});
        merge_json(&mut a, &json!({"env": {"A": "new"}, "list": [2]}));
        assert_eq!(a, json!({"env": {"KEEP": "1", "A": "new"}, "model": "x", "list": [2]}));
    }

    #[test]
    fn write_merges_backs_up_and_skips_unchanged() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.json");
        let genf = GeneratedFile { path_hint: "x".into(), language: "json".into(), content: "{\"env\": {\"A\": \"1\"}}".into(), merge: true };

        let w = write_config(&p, &genf).unwrap();
        assert_eq!((w.backup.clone(), w.unchanged, w.merged), (None, false, false));
        assert_eq!(std::fs::read_to_string(&p).unwrap(), genf.content);

        std::fs::write(&p, "{\"theme\": \"dark\", \"env\": {\"B\": \"2\"}}").unwrap();
        let w = write_config(&p, &genf).unwrap();
        assert!(w.merged);
        let b = w.backup.unwrap();
        assert!(b.ends_with("settings.json.anvil-backup"));
        assert_eq!(std::fs::read_to_string(&b).unwrap(), "{\"theme\": \"dark\", \"env\": {\"B\": \"2\"}}");
        let now: Value = serde_json::from_str(&std::fs::read_to_string(&p).unwrap()).unwrap();
        assert_eq!(now, json!({"theme": "dark", "env": {"A": "1", "B": "2"}}));

        let w = write_config(&p, &genf).unwrap();
        assert!(w.unchanged && w.backup.is_none());

        std::fs::write(&p, "{\"env\": {}}").unwrap();
        let w = write_config(&p, &genf).unwrap();
        assert!(w.backup.unwrap().ends_with("settings.json.anvil-backup-2"), "never overwrite an older backup");

        std::fs::write(&p, "not json").unwrap();
        assert!(write_config(&p, &genf).is_err());
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "not json", "left alone");

        let yaml = GeneratedFile { path_hint: "x".into(), language: "yaml".into(), content: "a: 1\n".into(), merge: false };
        let y = dir.path().join("c.yaml");
        std::fs::write(&y, "old: 1\n").unwrap();
        let w = write_config(&y, &yaml).unwrap();
        assert!(!w.merged && w.backup.is_some());
        assert_eq!(std::fs::read_to_string(&y).unwrap(), "a: 1\n");

        assert!(write_config(&dir.path().join("missing/x.json"), &genf).is_err(), "no folders are created");
        assert!(write_config(dir.path(), &genf).is_err(), "a folder is not a file");
    }

    #[test]
    fn jsonc_is_read_but_a_file_with_comments_is_not_rewritten() {
        let (plain, comments) = strip_jsonc("// Zed settings\n{\n  \"a\": \"http://x//y\", /* c */ \"b\": [1, 2,],\n}\n");
        assert!(comments);
        let v: Value = serde_json::from_str(&plain).unwrap();
        assert_eq!(v, json!({"a": "http://x//y", "b": [1, 2]}), "slashes inside strings stay");
        assert_eq!(strip_jsonc("{\"a\": \"q\\\"//\"}").1, false, "an escaped quote does not end the string");

        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.json");
        let genf = GeneratedFile { path_hint: "x".into(), language: "json".into(), content: "{\"env\": {\"A\": \"1\"}}".into(), merge: true };
        std::fs::write(&p, "{\"theme\": \"dark\",}").unwrap();
        assert!(write_config(&p, &genf).unwrap().merged, "a trailing comma is fine");
        let with_comments = "// Zed settings\n{\"theme\": \"dark\"}\n";
        std::fs::write(&p, with_comments).unwrap();
        let e = write_config(&p, &genf).unwrap_err().to_string();
        assert!(e.contains("has comments"), "{e}");
        assert_eq!(std::fs::read_to_string(&p).unwrap(), with_comments);
        assert_eq!(zed_settings_hint(crate::tools::clients::TargetOs::Windows), "~/AppData/Roaming/Zed/settings.json");
    }

    #[test]
    fn a_stored_key_becomes_a_placeholder_never_the_key() {
        let ep = Endpoint { engine: EngineKind::LmStudio, base_url: "http://127.0.0.1:1234".into(), model: "qwen".into(), api_key: None, context: None, max_output: None, thinking: Default::default() };
        let out = render_with_stored_key(Tool::Python, &ep, true);
        let text: String = out.files.iter().map(|f| f.content.clone()).collect::<Vec<_>>().join("
");
        assert!(text.contains("PASTE-YOUR-LM-STUDIO-API-KEY"), "{text}");
        assert!(out.notes[0].contains("credential store"));
        let plain = render_with_stored_key(Tool::Python, &ep, false);
        assert!(!plain.files.iter().any(|f| f.content.contains("PASTE-YOUR")));
    }
}
