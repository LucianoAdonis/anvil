//! The vision file a model needs before it reads pictures.
//!
//! Most models in the hub can read images, but only with a second file (`mmproj-*.gguf`) that
//! llama.cpp loads beside the model. A model downloaded without it answers text only. This finds
//! the file for a model that is on disk: beside it already, or to download into its folder.

use std::path::Path;

use serde::Serialize;

use super::hub::HubData;
use crate::profiles::{matching_mmproj, mmproj_beside};

/// Repos Anvil suggests that are outside the hub list: (repo, file, bytes).
const OTHER_REPOS: &[(&str, &str, u64)] = &[("unsloth/Qwen3.6-35B-A3B-MTP-GGUF", "mmproj-F16.gguf", 899_283_584)];

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct VisionDownload {
    pub repo: String,
    pub path: String,
    pub bytes: u64,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct VisionFile {
    /// The model it belongs to, as a path.
    pub model: String,
    /// What to download; `None` when the file is beside the model and only a reload is missing.
    pub download: Option<VisionDownload>,
}

/// The vision file for the GGUF at `model`, or `None` when Anvil knows of none. A download is
/// only named when it would land beside the model and a start would then pick it up, so it is for
/// models in Anvil's own folder (`<models_dir>/<publisher>/<repo>/`).
pub fn for_model(model: &str, models_dir: &Path, hub: &HubData) -> Option<VisionFile> {
    if mmproj_beside(model).is_some() {
        return Some(VisionFile { model: model.to_string(), download: None });
    }
    let path = Path::new(model);
    let (name, dir) = (path.file_name()?.to_string_lossy().to_string(), path.parent()?);
    if !path.is_file() {
        return None;
    }
    let listed = hub.models.iter().filter_map(|m| m.gguf.mmproj.as_ref().map(|f| (m.gguf.repo.as_str(), f.path.as_str(), f.bytes)));
    let (repo, file, bytes) = listed.chain(OTHER_REPOS.iter().copied()).find(|(repo, file, _)| {
        crate::downloads::dest_for(models_dir, repo, file).is_ok_and(|dest| dest.parent() == Some(dir))
    })?;
    let mut siblings: Vec<String> = std::fs::read_dir(dir).ok()?.flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect();
    let saved_as = file.rsplit('/').next().unwrap_or(file).to_string();
    siblings.push(saved_as);
    matching_mmproj(&name, &siblings)?;
    Some(VisionFile { model: model.to_string(), download: Some(VisionDownload { repo: repo.into(), path: file.into(), bytes }) })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::{catalog, hub};

    fn put(root: &Path, repo: &str, file: &str) -> String {
        let p = root.join(repo).join(file);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(&p, "x").unwrap();
        p.display().to_string()
    }

    #[test]
    fn every_suggested_model_has_one() {
        let (dir, hub) = (tempfile::tempdir().unwrap(), hub::bundled());
        for s in catalog::suggested() {
            let model = put(dir.path(), &s.repo, &s.file);
            let d = for_model(&model, dir.path(), &hub).and_then(|v| v.download).unwrap_or_else(|| panic!("{} has no vision file", s.id));
            assert_eq!(d.repo, s.repo);
            // Once it is there, only the reload is missing.
            put(dir.path(), &s.repo, &d.path);
            assert_eq!(for_model(&model, dir.path(), &hub), Some(VisionFile { model, download: None }));
        }
    }

    #[test]
    fn names_nothing_it_could_not_put_beside_the_model() {
        let (dir, other, hub) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), hub::bundled());
        let repo = "unsloth/Qwen3.5-9B-GGUF";
        // Another app's folder, a text-only model, a repo nobody listed, and a file that is gone.
        assert_eq!(for_model(&put(other.path(), repo, "Qwen3.5-9B-Q4_K_M.gguf"), dir.path(), &hub), None);
        assert_eq!(for_model(&put(dir.path(), "unsloth/phi-4-GGUF", "phi-4-Q4_K_M.gguf"), dir.path(), &hub), None);
        assert_eq!(for_model(&put(dir.path(), "me/mine", "mine-Q4_K_M.gguf"), dir.path(), &hub), None);
        assert_eq!(for_model(&dir.path().join(repo).join("gone.gguf").display().to_string(), dir.path(), &hub), None);
        // Two models in one folder: a file named for neither could belong to the other one.
        let a = put(dir.path(), repo, "Qwen3.5-9B-Q4_K_M.gguf");
        put(dir.path(), repo, "gemma-4-12b-it-Q4_K_M.gguf");
        assert_eq!(for_model(&a, dir.path(), &hub), None);
    }
}
