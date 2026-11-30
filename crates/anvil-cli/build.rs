// Gives anvil.exe a Windows version resource and the app icon. SignPath Foundation's
// artifact configuration (.signpath/artifact-configurations/default.xml) restricts signing
// to binaries whose ProductName is "Anvil" and whose ProductVersion is the release version.
fn main() {
    #[cfg(windows)]
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        let version = env!("CARGO_PKG_VERSION");
        let mut res = tauri_winres::WindowsResource::new();
        res.set("ProductName", "Anvil")
            .set("FileDescription", "Anvil CLI")
            .set("ProductVersion", version)
            .set("FileVersion", version)
            .set("CompanyName", "Luciano Adonis V.")
            .set("LegalCopyright", "Copyright (c) 2026 Luciano Adonis V. MIT License.")
            .set("OriginalFilename", "anvil.exe")
            .set("InternalName", "anvil")
            .set_icon("../../src-tauri/icons/icon.ico");
        res.compile().expect("compile the Windows version resource");
    }
}
