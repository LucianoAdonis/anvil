use std::{fs, process::Command};

#[test]
fn audit_gate_never_opens_or_repairs_the_store() {
    let home = std::env::temp_dir().join(format!(
        "anvil-audit-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let run = |args: &[&str]| {
        Command::new(env!("CARGO_BIN_EXE_anvil"))
            .env("ANVIL_HOME", &home)
            .args(args)
            .output()
            .unwrap()
    };
    assert!(!run(&["audit", "--json", "--gate"]).status.success());
    assert!(!home.exists());
    fs::create_dir(&home).unwrap();
    assert!(run(&["audit", "--gate"]).status.success());
    assert_eq!(fs::read_dir(&home).unwrap().count(), 0);
    let file = home.join("settings.json");
    fs::write(&file, "PRIVATE").unwrap();
    assert!(run(&["audit"]).status.success());
    assert!(!run(&["audit", "unwanted"]).status.success());
    let out = run(&["audit", "--gate", "--json"]);
    assert!(!out.status.success());
    let data: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(data["settings"]["issues"]["invalid"], 1);
    assert!(!data.to_string().contains("PRIVATE"));
    assert_eq!(fs::read_to_string(&file).unwrap(), "PRIVATE");
    fs::remove_file(file).unwrap();
    fs::remove_dir(home).unwrap();
}
