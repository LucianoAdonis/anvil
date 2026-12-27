//! Tools for local agents: MCP servers.
//!
//! - `catalog`: the curated list of servers (`data/tools.json`, `docs/TOOLS.md`).
//! - `config`: the user's setup in `<Anvil home>/tools.json`, the single source of truth.
//! - `clients`: MCP settings for LM Studio, Claude Code, OpenCode, Continue, Cline and Zed.
//! - `mcp`: a stdio MCP client on the official Rust SDK (`rmcp`).
//! - `agent`: the tool-calling loop (OpenAI tools API, MCP execution, approval).
//! - `loadout`: only the tools and skills a step needs, for small models and small contexts.
//! - `skills`: reusable prompts with the tools they need, in `<Anvil home>/skills/`.

pub mod access;
pub mod agent;
pub mod catalog;
pub mod clients;
pub mod config;
pub mod loadout;
pub mod mcp;
pub mod skills;

/// The user's home folder (for `~` in config paths).
pub fn home_dir() -> Option<std::path::PathBuf> {
    dirs::home_dir()
}
