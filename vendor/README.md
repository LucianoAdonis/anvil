# Temporary Tauri desktop patches

[RUSTSEC-2026-0724](https://github.com/RustSec/advisory-db/blob/main/crates/zbus/RUSTSEC-2026-0724.md) affects the Linux D-Bus connections in three Tauri plugins. Their published versions require zbus 5. Anvil uses local Cargo patches until [Tauri ships the migration](https://github.com/tauri-apps/plugins-workspace/issues/3716). The zbus 6 API dropped blocking connections, so all three plugins need code changes.

## Provenance

Each directory starts with the crates.io archive from the Anvil v0.11.1 lockfile. The table links the proposed source changes by Owen Kent. Only the indicated Rust file differs from the published Rust source in each directory.

| Crate | Source change | File |
| --- | --- | --- |
| [notification 2.8.1](https://crates.io/crates/tauri-plugin-notification/2.8.1) | [Tauri PR 3792](https://github.com/tauri-apps/plugins-workspace/pull/3792) at [b5658b3](https://github.com/owenpkent/plugins-workspace/commit/b5658b33da66493972e5430d80817897aaaa5079) | `src/desktop.rs` |
| [opener 2.7.3](https://crates.io/crates/tauri-plugin-opener/2.7.3) | [Proposed port at 12dcdfb](https://github.com/owenpkent/plugins-workspace/commit/12dcdfb3b68f0d616de70cbc46337008162dccd4) | `src/reveal_item_in_dir.rs` |
| [single-instance 2.5.5](https://crates.io/crates/tauri-plugin-single-instance/2.5.5) | [Tauri PR 3759](https://github.com/tauri-apps/plugins-workspace/pull/3759) at [f88a7fd](https://github.com/owenpkent/plugins-workspace/commit/f88a7fdae2e6467803a5ac7fd5cc58f066b4eb58) | `src/platform_impl/linux.rs` |

The normalized manifests require zbus 6.10 or later in the 6.x series for [RUSTSEC-2026-0740](https://rustsec.org/advisories/RUSTSEC-2026-0740.html). The opener must use the same zruntime 0.3 as zbus. Check the reverse dependency tree after each update. The single-instance callback only focuses the window. Keep blocking D-Bus operations off that callback thread.

This desktop subset retains the original licenses, source, build scripts, webview scripts and permission definitions. Native mobile projects, integration test targets, documentation, nested lockfiles and generated permissions are omitted. Tauri generates command permissions and schemas at build time.

## Retiring each patch

When a compatible plugin ships, remove its entry from the root `[patch.crates-io]` table and its directory here. Update just that plugin with `cargo update -p tauri-plugin-NAME`. Review the lockfile and run the following checks.

```sh
cargo tree --locked --target x86_64-unknown-linux-gnu -p anvil-app -i zbus
cargo tree --locked --target x86_64-unknown-linux-gnu -p anvil-app -i zruntime
cargo deny --locked check advisories sources
cargo test --workspace --locked
```

Confirm the Linux graph has no vulnerable zbus version and the audit passes. Run the desktop matrix, then check second-launch focus, revealing files and background notifications on a Linux desktop. Remove this directory and the empty patch table after the last migration.
