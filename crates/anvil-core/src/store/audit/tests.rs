use super::*;
use serde_json::json;

fn home() -> tempfile::TempDir {
    let d = tempfile::tempdir().unwrap();
    for dir in ["chats", "results", "profiles"] {
        fs::create_dir(d.path().join(dir)).unwrap();
    }
    d
}

fn result(root: &Path, id: &str, parent: Option<&str>) {
    let value = json!({
        "schema": "anvil-result/1", "id": id, "created_at": "2026-11-28T17:54:30Z", "anvil_version": "0.10.0",
        "engine": "llamacpp", "endpoint": "loopback:8080", "model": "private-model.gguf", "suite":"quick", "thinking":"off",
        "profile":null, "hardware":null,"validity":"valid", "validity_notes":[], "scenarios":[], "repeat_of":parent,
        "parallel":2, "label":"PRIVATE LABEL"
    });
    fs::write(root.join(format!("results/{id}.json")), value.to_string()).unwrap();
}

#[test]
fn missing_home_is_not_created_or_reported_clean() {
    let d = home();
    let root = d.path().join("absent");
    assert!(audit(&root).needs_review());
    assert!(!root.exists());
    assert!(!audit(d.path()).needs_review());
}

#[test]
fn inspects_both_settings_copies_without_triggering_recovery() {
    let d = home();
    let root = d.path();
    fs::write(root.join("settings.json"), "private damaged settings").unwrap();
    fs::write(root.join("settings.json.bak"), "\u{feff}{}").unwrap();
    let a = audit(root);
    assert_eq!(a.settings.readable, 0);
    assert_eq!(a.backup.readable, 1);
    assert_eq!(a.settings.issues[&Issue::Invalid], 1);
    assert_eq!(
        fs::read_to_string(root.join("settings.json")).unwrap(),
        "private damaged settings"
    );
    assert_eq!(fs::read_dir(root).unwrap().count(), 5);
}

#[test]
fn checks_result_lineage_without_walking_past_cycles_or_exposing_ids() {
    let d = home();
    for (id, parent) in [
        ("private-A", "B"),
        ("B", "private-A"),
        ("C", "B"),
        ("D", "gone"),
        ("E", "E"),
    ] {
        result(d.path(), id, Some(parent));
    }
    result(d.path(), "F", None);
    let a = audit(d.path());
    assert_eq!(a.results.readable, 6);
    assert_eq!(a.results.issues[&Issue::Cycle], 3);
    assert_eq!(a.results.issues[&Issue::UnresolvedBaseline], 1);
    let summary = serde_json::to_string(&a).unwrap().to_lowercase();
    for secret in [
        "private",
        "loopback",
        "8080",
        "gone",
        &d.path().to_string_lossy(),
    ] {
        assert!(!summary.contains(secret));
    }
}

#[test]
fn mismatched_filename_cannot_resolve_a_saved_repeat() {
    let d = home();
    result(d.path(), "hidden", None);
    fs::rename(
        d.path().join("results/hidden.json"),
        d.path().join("results/other.json"),
    )
    .unwrap();
    result(d.path(), "repeat", Some("hidden"));
    let a = audit(d.path());
    assert_eq!(a.results.issues[&Issue::WrongFile], 1);
    assert_eq!(a.results.issues[&Issue::UnresolvedBaseline], 1);
}

#[test]
fn checks_chat_and_memory_links_without_serializing_content() {
    let d = home();
    let chats = d.path().join("chats");
    fs::write(
        chats.join("c1.json"),
        r#"{"id":"c1","title":"secret","folder_id":"missing"}"#,
    )
    .unwrap();
    fs::write(chats.join("_library.json"),r#"{"folders":[{"id":"a","name":"secret"}],"memories":[{"id":"x","text":"secret","folder_id":"b"}]}"#).unwrap();
    let a = audit(d.path());
    assert_eq!(a.chats.issues[&Issue::UnresolvedFolder], 1);
    assert_eq!(a.library.issues[&Issue::UnresolvedFolder], 1);
    assert!(!serde_json::to_string(&a).unwrap().contains("secret"));
    fs::write(chats.join("_library.json"), "{").unwrap();
    let broken = audit(d.path());
    assert_eq!(broken.library.issues[&Issue::Invalid], 1);
    assert!(!broken.chats.issues.contains_key(&Issue::UnresolvedFolder));
}

#[test]
fn limits_large_files_and_ignores_unrelated_extensions() {
    let d = home();
    fs::File::create(d.path().join("profiles/big.toml"))
        .unwrap()
        .set_len(MAX_FILE + 1)
        .unwrap();
    fs::write(d.path().join("profiles/broken.toml"), "name = [").unwrap();
    fs::write(d.path().join("profiles/other.txt"), "unrelated").unwrap();
    let a = audit(d.path());
    assert_eq!(a.profiles.files, 2);
    assert_eq!(a.profiles.issues[&Issue::Invalid], 1);
    assert_eq!(a.profiles.issues[&Issue::Limit], 1);
    assert_eq!(a.profiles.bytes, MAX_FILE + 9);
}

#[cfg(unix)]
#[test]
fn links_to_files_and_directories_are_not_followed() {
    let d = home();
    let root = d.path();
    std::os::unix::fs::symlink("profiles", root.join("settings.json")).unwrap();
    std::os::unix::fs::symlink("../profiles", root.join("results/link.json")).unwrap();
    fs::rename(root.join("chats"), root.join("other")).unwrap();
    std::os::unix::fs::symlink("other", root.join("chats")).unwrap();
    let a = audit(root);
    for section in [a.settings, a.results, a.chats] {
        assert_eq!(section.issues[&Issue::Skipped], 1);
        assert_eq!(section.readable, 0);
    }
}

#[test]
fn validates_profile_content_and_detects_a_copy_saved_under_another_name() {
    let d = home();
    let profile = "name='local'\nengine='lmstudio'\nmodel='fixture'\nparallel=2\nthinking='off'\n";
    for file in ["local.toml", "copy.toml"] {
        fs::write(d.path().join("profiles").join(file), profile).unwrap();
    }
    fs::write(
        d.path().join("profiles/invalid.toml"),
        profile.replace("name='local'", "name='bad name'"),
    )
    .unwrap();
    let section = audit(d.path()).profiles;
    assert_eq!(section.readable, 1);
    for issue in [Issue::Duplicate, Issue::Invalid, Issue::WrongFile] {
        assert_eq!(section.issues[&issue], 1);
    }
}

#[test]
fn excludes_unsupported_results_and_bounds_aggregate_reads() {
    let d = home();
    result(d.path(), "first", None);
    let p = d.path().join("results/first.json");
    let content = fs::read_to_string(&p)
        .unwrap()
        .replace("anvil-result/1", "anvil-result/2");
    fs::write(&p, content).unwrap();
    let mut section = audit(d.path()).results;
    assert_eq!(section.issues[&Issue::Unsupported], 1);
    let mut remaining = 2;
    assert!(section.read(&p, &mut remaining, false).is_none());
    assert_eq!(section.issues[&Issue::Limit], 1);
    assert_eq!(remaining, 2);
}

#[test]
fn chat_metadata_is_not_mistaken_for_a_conversation() {
    let d = home();
    let dir = d.path().join("chats");
    fs::write(dir.join(crate::chat_presets::FILE), "{}").unwrap();
    fs::write(dir.join("_other.json"), "{}").unwrap();
    assert!(!audit(d.path()).needs_review());
    fs::write(dir.join("_library.json"),r#"{"folders":[{"id":"a","name":"  "}],"memories":[{"id":"x","text":"one"},{"id":"x","text":"two"},{"id":"bad/id","text":"bad"},{"id":"y","text":"  "}]}"#).unwrap();
    let a = audit(d.path());
    assert_eq!(a.chats.files, 0);
    assert_eq!(a.library.issues[&Issue::Invalid], 3);
    assert_eq!(a.library.issues[&Issue::Duplicate], 1);
}
