//! Validate the curated GGUF packages before caching them and reconcile them
//! with the existing scan. No network requests or file contents are involved.

use std::collections::HashSet;
use std::path::Path;

use serde::{Deserialize, Serialize};

use super::{HubData, Quant, QuantFile};
use crate::library::{
    mlx::valid_repo_id,
    scan::{self, LibraryFile},
};
use crate::storage::service::model_key;
use crate::{Error, Result};

fn filename(file: &QuantFile) -> &str {
    file.path.rsplit('/').next().unwrap_or_default()
}

fn valid_file(file: &QuantFile) -> bool {
    file.bytes > 0
        && file.path.to_ascii_lowercase().ends_with(".gguf")
        && file.path.split('/').all(|part| {
            !matches!(part, "" | "." | "..")
                && part
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._-+".contains(&c))
        })
}

/// The queue flattens paths to file names. Refuse aliases, malformed split
/// series, and totals that could understate the disk or memory requirement.
fn valid_quant(q: &Quant, projector: Option<&QuantFile>) -> bool {
    if q.label.trim().is_empty() || q.files.is_empty() || q.lookup_bytes >= q.bytes {
        return false;
    }
    let mut names = HashSet::new();
    if let Some(p) = projector {
        names.insert(filename(p).to_ascii_lowercase());
    }
    let mut total = 0_u64;
    for f in &q.files {
        if !valid_file(f) || !names.insert(filename(f).to_ascii_lowercase()) {
            return false;
        }
        let Some(sum) = total.checked_add(f.bytes) else {
            return false;
        };
        total = sum;
    }
    if total != q.bytes
        || total
            .checked_add(projector.map_or(0, |p| p.bytes))
            .is_none()
    {
        return false;
    }
    let weights = if q.lookup_bytes > 0 {
        let Some((table, weights)) = q.files.split_last() else {
            return false;
        };
        if table.bytes != q.lookup_bytes
            || scan::is_projector_name(filename(table))
            || scan::shard_of(filename(table)).is_some()
        {
            return false;
        }
        weights
    } else {
        q.files.as_slice()
    };
    let base = model_key(filename(&weights[0]));
    weights.iter().enumerate().all(|(i, f)| {
        let name = filename(f);
        !scan::is_projector_name(name)
            && match scan::shard_of(name) {
                Some((part, count)) => {
                    part as usize == i + 1
                        && count as usize == weights.len()
                        && model_key(name) == base
                }
                None => weights.len() == 1,
            }
    })
}

pub(super) fn validate(data: &HubData) -> Result<()> {
    for m in &data.models {
        let g = &m.gguf;
        let mut labels = HashSet::new();
        if m.id.trim().is_empty()
            || !valid_repo_id(&g.repo)
            || g.quants.is_empty()
            || g.mmproj
                .as_ref()
                .is_some_and(|p| !valid_file(p) || !scan::is_projector_name(filename(p)))
            || g.quants.iter().any(|q| {
                !labels.insert(q.label.to_ascii_lowercase()) || !valid_quant(q, g.mmproj.as_ref())
            })
        {
            return Err(Error::Parse(
                "invalid or ambiguous model hub GGUF package".into(),
            ));
        }
    }
    Ok(())
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Presence {
    Missing,
    Partial,
    Conflict,
    Complete,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct Inventory {
    pub state: Presence,
    /// Per required file in manifest order. True means one matching filename
    /// and size. The set can still be in conflict across different folders.
    pub present: Vec<bool>,
    /// Partial sets in a different library folder cannot be completed by the app queue.
    #[serde(default)]
    pub outside_destination: bool,
    /// Checked beside the weights, or in the queue destination when none are present.
    #[serde(default)]
    pub projector: Option<Presence>,
}

/// A launch by file name must resolve to one unambiguous set in one folder.
/// This corroborates sizes and co-location, never the content or its hash.
pub fn inventory(
    q: &Quant,
    files: &[LibraryFile],
    destination: &Path,
    projector: Option<&QuantFile>,
) -> Inventory {
    let mut folder = None;
    let mut conflict = false;
    let mut present = Vec::with_capacity(q.files.len());
    for expected in &q.files {
        let mut found = files
            .iter()
            .filter(|f| f.file_name.eq_ignore_ascii_case(filename(expected)));
        let Some(actual) = found.next() else {
            present.push(false);
            continue;
        };
        let unique = found.next().is_none() && actual.size == expected.bytes && !actual.mmproj;
        present.push(unique);
        let parent = Path::new(&actual.path).parent();
        if !unique || parent.is_none() || folder.is_some() && parent != folder {
            conflict = true;
        }
        folder = parent;
    }
    let state = if conflict {
        Presence::Conflict
    } else if !present.contains(&true) {
        Presence::Missing
    } else if present.contains(&false) {
        Presence::Partial
    } else {
        Presence::Complete
    };
    let folder = folder.unwrap_or(destination);
    let projector = projector.map(|expected| {
        let mut matches = files.iter().filter(|f| {
            f.file_name.eq_ignore_ascii_case(filename(expected))
                && Path::new(&f.path).parent() == Some(folder)
        });
        match matches.next() {
            None => Presence::Missing,
            Some(file)
                if matches.next().is_none() && file.mmproj && file.size == expected.bytes =>
            {
                Presence::Complete
            }
            Some(_) => Presence::Conflict,
        }
    });
    Inventory {
        state,
        present,
        outside_destination: folder != destination,
        projector,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn split() -> Quant {
        let files = [
            "m-00001-of-00002.gguf",
            "m-00002-of-00002.gguf",
            "index.gguf",
        ]
        .map(|name| QuantFile {
            path: format!("sub/{name}"),
            bytes: 10,
        });
        Quant {
            label: "Q4".into(),
            bytes: 30,
            lookup_bytes: 10,
            files: files.into(),
        }
    }

    #[test]
    fn rejects_traversal_collisions_wrong_totals_and_inconsistent_parts() {
        let q = split();
        assert!(valid_quant(&q, None));
        for bad in [
            "../x.gguf",
            "sub//file.gguf",
            "other/x.txt",
            "sub/mmproj-f16.gguf",
            "https://example.org/x.gguf",
            "f%20a.gguf",
            "sub/M-00001-of-00002.gguf",
        ] {
            let mut changed = q.clone();
            changed.files[2].path = bad.into();
            assert!(!valid_quant(&changed, None));
        }
        for bad in [
            "m-00002-of-00003.gguf",
            "other-00002-of-00002.gguf",
            "piece.gguf",
        ] {
            let mut changed = q.clone();
            changed.files[1].path = bad.into();
            assert!(!valid_quant(&changed, None));
        }
        assert!(!valid_quant(
            &Quant {
                bytes: 31,
                ..q.clone()
            },
            None
        ));
        assert!(!valid_quant(
            &Quant {
                lookup_bytes: 7,
                ..q.clone()
            },
            None
        ));
        assert!(!valid_quant(&q, Some(&q.files[0])));
        let mut huge = q;
        huge.files[0].bytes = u64::MAX;
        assert!(!valid_quant(&huge, None));
    }

    #[test]
    fn refuses_duplicate_labels_and_unresolved_repo_ids() {
        let mut data = super::super::bundled();
        let mut duplicate = data.models[0].gguf.quants[0].clone();
        duplicate.label.make_ascii_lowercase();
        data.models[0].gguf.quants.push(duplicate);
        assert!(validate(&data).is_err());
        data.models[0].gguf.quants.pop();
        data.models[0].gguf.repo = "../other".into();
        assert!(validate(&data).is_err());
    }

    #[test]
    fn distinguishes_queue_destination_and_checks_only_the_projector_beside_the_weights() {
        let dest = Path::new("/private/models/org/repo");
        let q = split();
        let projector = QuantFile {
            path: "sub/mmproj-f16.gguf".into(),
            bytes: 20,
        };
        let part = LibraryFile {
            file_name: filename(&q.files[0]).into(),
            path: dest.join(filename(&q.files[0])).display().to_string(),
            size: 10,
            ..Default::default()
        };
        let other = LibraryFile {
            path: "/somewhere/mmproj-f16.gguf".into(),
            file_name: filename(&projector).into(),
            size: projector.bytes,
            mmproj: true,
            ..Default::default()
        };
        let mut items = vec![part, other.clone()];
        let check = |files: &[LibraryFile]| inventory(&q, files, dest, Some(&projector));
        let partial = check(&items);
        assert!(!partial.outside_destination);
        assert_eq!(partial.present, [true, false, false]);
        assert_eq!(partial.projector, Some(Presence::Missing));
        items.push(LibraryFile {
            path: dest.join(filename(&projector)).display().to_string(),
            ..other
        });
        assert_eq!(check(&items).projector, Some(Presence::Complete));
        items[2].size += 1;
        assert_eq!(check(&items).projector, Some(Presence::Conflict));
        items[0].path = "/somewhere/weights.gguf".into();
        let outside = check(&items);
        assert!(outside.outside_destination);
        assert_eq!(outside.projector, Some(Presence::Complete));
        assert!(
            !serde_json::to_string(&outside)
                .unwrap()
                .contains("somewhere")
        );
    }

    #[test]
    fn checks_every_file_including_disk_only_tables_without_exposing_paths() {
        let q = split();
        let mut local: Vec<_> = q
            .files
            .iter()
            .map(|f| LibraryFile {
                file_name: filename(f).into(),
                path: format!("/private/{}", filename(f)),
                size: f.bytes,
                ..Default::default()
            })
            .collect();
        let inventory =
            |q: &Quant, files: &[LibraryFile]| inventory(q, files, Path::new("/private"), None);
        assert_eq!(inventory(&q, &[]).state, Presence::Missing);
        let partial = inventory(&q, &local[..2]);
        assert_eq!(partial.state, Presence::Partial);
        assert_eq!(partial.present, [true, true, false]);
        let complete = inventory(&q, &local);
        assert_eq!(complete.state, Presence::Complete);
        assert!(
            !serde_json::to_string(&complete)
                .unwrap()
                .contains("private")
        );
        local[1].size = 9;
        assert_eq!(inventory(&q, &local).state, Presence::Conflict);
        local[1].size = 10;
        local[1].path = "/other/x.gguf".into();
        assert_eq!(inventory(&q, &local).state, Presence::Conflict);
        local[1].path = "/private/x.gguf".into();
        local.push(local[0].clone());
        assert_eq!(inventory(&q, &local).state, Presence::Conflict);
    }
}
