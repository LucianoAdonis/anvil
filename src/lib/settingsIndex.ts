// Every Settings section with the words people search for, so the command palette (Ctrl+K)
// finds a setting by what it does ("speed limit", "notifications") and jumps to it.
// Each `id` is the section's element id after `settings-` on the Settings page.

import { msg } from "./i18n";
export interface SettingsEntry {
  id: string;
  label: string;
  keywords: string;
}

export const SETTINGS_INDEX: SettingsEntry[] = [
  { id: "appearance", label: msg("Appearance"), keywords: "theme dark light system colours colors look text size font zoom bigger larger smaller accessibility language idioma español spanish english" },
  { id: "engines", label: msg("Engine discovery and llama.cpp"), keywords: "ports servers endpoints remote url router llama.cpp builds stable nightly channel folders keep running after close quit exit background" },
  { id: "updates", label: msg("Privacy and updates"), keywords: "update checks automatic notifications notify telemetry privacy" },
  { id: "experience", label: msg("Experience level"), keywords: "beginner newcomer expert explain tips level" },
  { id: "help", label: msg("Help"), keywords: "guide glossary shortcuts first run" },
  { id: "models", label: msg("Model folders"), keywords: "models folders scan gguf library paths disk" },
  { id: "downloads", label: msg("Downloads"), keywords: "speed limit bandwidth mbps stable fast connections files at once retry router wifi pause benchmark hugging face hf token sign in login account gated" },
  { id: "benchmarks", label: msg("Benchmark defaults"), keywords: "suite quick standard deep thinking default" },
  { id: "sharing", label: msg("Community results"), keywords: "share sharing community leaderboard upload results server" },
  { id: "transfer", label: msg("Backup and transfer"), keywords: "export import backup profiles settings move another pc" },
  { id: "privacy", label: msg("About Anvil"), keywords: "version license what anvil changes files uninstall footprint" },
  { id: "diagnostics", label: msg("Logs and diagnostics"), keywords: "logs crash debug diagnostics bug report problem support" },
];
