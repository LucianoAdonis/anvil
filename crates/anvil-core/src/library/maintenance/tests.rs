use super::*;
use std::fs;

fn root() -> (tempfile::TempDir, PathBuf) {
    let d = tempfile::tempdir().unwrap();
    let home = d.path().canonicalize().unwrap();
    fs::create_dir(home.join("models")).unwrap();
    (d, home)
}

fn file(root: &Path, leaf: &str, size: usize) {
    let path = root.join(leaf);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, vec![0u8; size]).unwrap();
}

fn entry<'a>(r: &'a Report, leaf: &str) -> &'a Asset {
    r.assets.iter().find(|a| a.path == leaf).unwrap()
}

#[test]
fn only_registered_directories_can_be_inspected_and_settings_are_never_repaired() {
    let (_tmp, home) = root();
    let dir = home.join("models");
    file(&dir, "x.gguf", 32);
    let stale = home.join("settings.json");
    fs::write(&stale, "{bad data").unwrap();
    let list = review(&home, None, &[]).unwrap();
    assert!(!list.settings_known);
    assert!(list.report.is_none());
    assert_eq!(fs::read_to_string(&stale).unwrap(), "{bad data");
    assert!(!home.join("settings.json.bak").exists());
    let outside = home.join("other");
    file(&outside, "else.gguf", 40);
    assert!(review(&home, outside.to_str(), &[]).is_err());
    assert!(review(&home, dir.join("../other").to_str(), &[]).is_err());
    fs::write(
        &stale,
        serde_json::json!({"model_dirs": [outside]}).to_string(),
    )
    .unwrap();
    let data = review(&home, outside.to_str(), &[]).unwrap();
    assert!(data.settings_known);
    let r = data.report.unwrap();
    assert_eq!(r.assets[0].path, "else.gguf");
    assert!(!serde_json::to_string(&r)
        .unwrap()
        .contains(home.to_str().unwrap()));
}

#[test]
fn portable_budget_counts_paths_but_preserved_links_count_one_object() {
    let (_tmp, dir) = root();
    file(&dir, "models/A.gguf", 100);
    let models = dir.join("models");
    fs::hard_link(models.join("A.gguf"), models.join("renamed.gguf")).unwrap();
    file(&models, "other/A.gguf", 100);
    let r = inspect(&models, &[]).unwrap();
    assert_eq!(r.copy_bytes, Some(300));
    assert_eq!(r.linked_bytes, Some(200));
    assert_eq!(r.files, 3);
    assert_eq!(entry(&r, "renamed.gguf").same_as.as_deref(), Some("A.gguf"));
    assert!(entry(&r, "other/A.gguf").same_as.is_none());
    assert!(fs::read(models.join("renamed.gguf")).unwrap().len() == 100);
}

#[test]
fn distinguishes_download_activity_and_partial_files_without_opening_them() {
    let (_tmp, dir) = root();
    let queue = vec![
        (dir.join("busy.gguf"), DownloadState::Done),
        (dir.join("busy.gguf"), DownloadState::Running),
        (dir.join("wait.gguf"), DownloadState::Paused),
        (dir.join("old.gguf"), DownloadState::Cancelled),
    ];
    for name in [
        "busy.gguf.part",
        "busy.gguf.part.chunks.json",
        "wait.gguf.part",
        "old.gguf.part",
        "other.gguf.part",
        "alone.gguf.part.chunks.json",
        "notes.part",
    ] {
        file(&dir, name, 1024);
    }
    let r = inspect(&dir, &queue).unwrap();
    assert_eq!(r.assets.len(), 6);
    assert_eq!(r.copy_bytes, Some(0));
    for (path, issue) in [
        ("busy.gguf.part", Flag::Active),
        ("busy.gguf.part.chunks.json", Flag::Active),
        ("wait.gguf.part", Flag::Paused),
        ("old.gguf.part", Flag::Finished),
        ("other.gguf.part", Flag::Untracked),
        ("alone.gguf.part.chunks.json", Flag::MissingPart),
    ] {
        assert!(entry(&r, path).flags.contains(&issue));
    }
}

#[test]
fn excludes_recovery_and_empty_files_from_the_backup_without_claiming_they_are_safe_to_remove() {
    let (_tmp, dir) = root();
    file(&dir, "copy.gguf.anvil-part", 48);
    file(&dir, "q.anvil-dedupe", 100);
    file(&dir, "bad.gguf", 0);
    file(&dir, "ok.gguf", 101);
    file(&dir, "ignored.tmp", 900);
    let r = inspect(&dir, &[]).unwrap();
    assert_eq!(r.files, 1);
    assert_eq!(r.copy_bytes, Some(101));
    assert_eq!(r.assets.len(), 4);
    assert!(entry(&r, "copy.gguf.anvil-part")
        .flags
        .contains(&Flag::MoveCopy));
    assert!(entry(&r, "q.anvil-dedupe")
        .flags
        .contains(&Flag::LinkBackup));
    assert!(entry(&r, "bad.gguf").flags.contains(&Flag::Empty));
}

#[test]
fn flags_isolated_projectors_and_problematic_windows_names() {
    let (_tmp, dir) = root();
    file(&dir, "vision/mmproj-Q4.gguf", 90);
    file(&dir, "normal/mmproj-F16.gguf", 12);
    file(&dir, "normal/model.gguf", 100);
    let r = inspect(&dir, &[]).unwrap();
    assert_eq!(r.projectors, 2);
    assert!(entry(&r, "vision/mmproj-Q4.gguf")
        .flags
        .contains(&Flag::IsolatedProjector));
    assert!(entry(&r, "normal/mmproj-F16.gguf").flags.is_empty());
    for p in [
        "group/CON.gguf",
        "foo./x.gguf",
        "nul/file.gguf",
        "a:b.gguf",
        "COM¹.gguf",
        "LPT².gguf",
        "PRN .gguf",
        "CONIN$.gguf",
    ] {
        assert!(windows_problem(p), "{p}");
    }
    assert!(!windows_problem("group/normal.gguf"));
}

#[test]
fn reports_lowercase_restore_collisions_even_on_a_case_insensitive_host() {
    let names = ["A/Q.gguf", "a/q.GGUF", "a/z.gguf"];
    let clashes = collisions(names.iter().copied());
    assert!(clashes.contains("a/q.gguf"));
    assert!(!clashes.contains("a/z.gguf"));
    let nested = collisions(["leaf.gguf", "LEAF.GGUF/q.gguf"].into_iter());
    assert_eq!(nested.len(), 2);
}

#[test]
fn depth_and_entry_limits_are_explicit_instead_of_reporting_an_empty_scan_as_complete() {
    let (_tmp, dir) = root();
    file(&dir, "one/two/three/four/five/six/seven/beyond.gguf", 40);
    let r = inspect(&dir, &[]).unwrap();
    assert!(r.limited);
    assert!(r.assets.is_empty());
    assert_eq!(safe_add(Some(MAX_SAFE), 1), None);
    let mut walk = Walk {
        visited: MAX_ENTRIES,
        ..Default::default()
    };
    assert!(!walk.next());
    assert!(walk.limited);
}

#[cfg(unix)]
#[test]
fn links_are_checked_by_name_inside_the_selected_root_without_following_or_returning_external_paths(
) {
    use std::os::unix::fs::symlink;
    let (_tmp, home) = root();
    let dir = home.join("models");
    file(&dir, "real/x.gguf", 23);
    file(&home, "private/secret.gguf", 55);
    fs::create_dir(dir.join("links")).unwrap();
    symlink("../real/x.gguf", dir.join("links/live.gguf")).unwrap();
    symlink("../lost/x.gguf", dir.join("links/broken.gguf")).unwrap();
    symlink(home.join("private/secret.gguf"), dir.join("outside.gguf")).unwrap();
    symlink(home.join("private"), dir.join("linked_dir")).unwrap();
    symlink("linked_dir/secret.gguf", dir.join("via-dir.gguf")).unwrap();
    symlink("cycle.gguf", dir.join("cycle.gguf")).unwrap();
    let r = inspect(&dir, &[]).unwrap();
    assert_eq!(r.files, 1);
    assert_eq!(r.copy_bytes, Some(23));
    assert!(entry(&r, "links/live.gguf")
        .flags
        .contains(&Flag::InternalLink));
    assert_eq!(
        entry(&r, "links/live.gguf").target.as_deref(),
        Some("real/x.gguf")
    );
    assert_eq!(
        entry(&r, "links/broken.gguf").target.as_deref(),
        Some("lost/x.gguf")
    );
    assert!(entry(&r, "outside.gguf").target.is_none());
    assert!(entry(&r, "links/broken.gguf")
        .flags
        .contains(&Flag::MissingLink));
    assert_eq!(
        entry(&r, "links/broken.gguf").candidate.as_deref(),
        Some("real/x.gguf")
    );
    assert!(entry(&r, "outside.gguf").flags.contains(&Flag::OutsideLink));
    for name in ["via-dir.gguf", "cycle.gguf"] {
        assert!(entry(&r, name).flags.contains(&Flag::UnknownLink));
    }
    assert!(!serde_json::to_string(&r).unwrap().contains("secret"));
    assert!(inspect(&dir.join("linked_dir"), &[]).is_err());
    assert!(inspect(&dir.join("linked_dir/subfolder"), &[]).is_err());
}

#[cfg(unix)]
#[test]
fn refuses_linked_settings_and_does_not_resolve_ambiguous_repair_candidates() {
    use std::os::unix::fs::symlink;
    let (_tmp, home) = root();
    let config = home.join("settings.json");
    fs::write(home.join("other"), "{}").unwrap();
    symlink("other", &config).unwrap();
    assert!(!review(&home, None, &[]).unwrap().settings_known);
    let dir = home.join("models");
    file(&dir, "one/x.gguf", 23);
    file(&dir, "two/x.gguf", 23);
    symlink("gone/x.gguf", dir.join("broken.gguf")).unwrap();
    let r = inspect(&dir, &[]).unwrap();
    assert!(entry(&r, "broken.gguf").candidate.is_none());
    assert!(config.is_symlink());
}

#[test]
fn incomplete_inventory_keeps_absent_targets_unconfirmed_and_never_assumes_identity() {
    let mut w = Walk {
        skipped: 1,
        ..Default::default()
    };
    w.register(
        "not-available.gguf".into(),
        Node::Link(Some("missing.gguf".into())),
    );
    w.register("mmproj-f32.gguf".into(), Node::File(32, None));
    w.register("x.gguf.part.chunks.json".into(), Node::File(32, None));
    w.register("other.gguf".into(), Node::Other);
    let r = build(Path::new("root"), w, &[]);
    assert_eq!(r.copy_bytes, Some(32));
    assert_eq!(r.linked_bytes, None);
    assert_eq!(entry(&r, "not-available.gguf").flags, [Flag::UnknownLink]);
    assert_eq!(entry(&r, "mmproj-f32.gguf").flags, [Flag::IdentityUnknown]);
    assert_eq!(
        entry(&r, "x.gguf.part.chunks.json").flags,
        [Flag::Untracked]
    );
    assert_eq!(entry(&r, "other.gguf").flags, [Flag::Unsupported]);
}

#[cfg(unix)]
#[test]
fn changes_between_aliases_and_case_uncertainty_never_yield_firm_conclusions() {
    let mut w = Walk::default();
    w.register("part.gguf".into(), Node::File(100, Some((1, 1))));
    w.register("second.gguf".into(), Node::File(120, Some((1, 1))));
    w.register("ref.gguf".into(), Node::Link(Some("Part.gguf".into())));
    let r = build(Path::new("root"), w, &[]);
    assert_eq!(entry(&r, "second.gguf").flags, [Flag::Changing]);
    assert_eq!(entry(&r, "ref.gguf").flags, [Flag::UnknownLink]);
    assert_eq!(r.copy_bytes, None);
    assert_eq!(r.linked_bytes, None);
}

#[cfg(unix)]
#[test]
fn terminal_separators_cannot_identify_a_regular_file_as_a_link_target() {
    use std::os::unix::fs::symlink;
    let (_tmp, root) = root();
    file(&root, "x.gguf", 32);
    symlink("x.gguf/", root.join("slash.gguf")).unwrap();
    symlink("x.gguf/.", root.join("dot.gguf")).unwrap();
    let r = inspect(&root, &[]).unwrap();
    for path in ["slash.gguf", "dot.gguf"] {
        assert_eq!(entry(&r, path).flags, [Flag::UnknownLink]);
    }
}
