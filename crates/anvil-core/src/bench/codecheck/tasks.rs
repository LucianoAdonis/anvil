//! The default task set. Each task is one text file in `tasks/`: a title, a kind and a prompt,
//! then the project's files, the tests the model can run, the hidden tests that decide, a
//! solution that passes them and a plausible wrong fix that does not. The unit tests run both
//! through the sandbox, so a task that cannot be solved or cannot fail never ships.

use super::sandbox::Files;

pub const HIDDEN: &str = "test/hidden.test.js";

const SOURCES: [(&str, &str); 10] = [
    ("pages", include_str!("tasks/pages.txt")),
    ("duration", include_str!("tasks/duration.txt")),
    ("rename", include_str!("tasks/rename.txt")),
    ("cache", include_str!("tasks/cache.txt")),
    ("csv", include_str!("tasks/csv.txt")),
    ("invoice", include_str!("tasks/invoice.txt")),
    ("limiter", include_str!("tasks/limiter.txt")),
    ("graph", include_str!("tasks/graph.txt")),
    ("formula", include_str!("tasks/formula.txt")),
    ("history", include_str!("tasks/history.txt")),
];

#[derive(Clone, Debug, Default)]
pub struct Task {
    pub id: String,
    pub title: String,
    /// "bug", "feature" or "refactor".
    pub kind: String,
    pub prompt: String,
    /// What the model sees: sources and visible tests.
    pub files: Files,
    pub hidden: String,
    /// Files changed by the reference solution and by the wrong fix (used by tests only).
    pub solution: Files,
    pub wrong: Files,
}

pub fn is_test_file(path: &str) -> bool {
    path.starts_with("test/")
}

fn parse(id: &str, text: &str) -> Task {
    let text = text.replace("\r\n", "\n");
    let mut parts = text.split("\n=== ");
    let mut task = Task { id: id.into(), ..Default::default() };
    let head = parts.next().unwrap_or_default();
    let (meta, prompt) = head.split_once("\nprompt:\n").unwrap_or((head, ""));
    for line in meta.lines() {
        if let Some(v) = line.strip_prefix("title: ") {
            task.title = v.into();
        } else if let Some(v) = line.strip_prefix("kind: ") {
            task.kind = v.into();
        }
    }
    task.prompt = prompt.trim().into();
    for part in parts {
        let (name, body) = part.split_once('\n').unwrap_or((part, ""));
        let body = format!("{}\n", body.trim_end());
        if name == "hidden" {
            task.hidden = body;
        } else if let Some(p) = name.strip_prefix("solution ") {
            task.solution.insert(p.into(), body);
        } else if let Some(p) = name.strip_prefix("wrong ") {
            task.wrong.insert(p.into(), body);
        } else {
            task.files.insert(name.into(), body);
        }
    }
    task
}

pub fn tasks() -> Vec<Task> {
    SOURCES.iter().map(|(id, text)| parse(id, text)).collect()
}

#[cfg(test)]
mod tests {
    use super::super::{grade, visible_tests};
    use super::*;

    fn with(task: &Task, change: &Files) -> Files {
        let mut f = task.files.clone();
        f.extend(change.clone());
        f
    }

    #[test]
    fn every_task_can_be_solved_and_can_be_failed() {
        for t in tasks() {
            assert!(!t.title.is_empty() && ["bug", "feature", "refactor"].contains(&t.kind.as_str()) && t.prompt.len() > 100, "{}", t.id);
            let start = grade(&t, &t.files).unwrap();
            assert!(!start.ok(), "{}: the untouched project already passes", t.id);
            let solved = with(&t, &t.solution);
            let good = grade(&t, &solved).unwrap();
            assert!(good.ok(), "{}: the solution fails: {}", t.id, good.text());
            let shown = visible_tests(&solved).unwrap();
            assert!(shown.ok(), "{}: the solution fails the visible tests: {}", t.id, shown.text());
            // The wrong fix passes what the model can see, so only the hidden tests catch it.
            let wrong = with(&t, &t.wrong);
            let seen = visible_tests(&wrong).unwrap();
            assert!(seen.ok(), "{}: the wrong fix fails the visible tests: {}", t.id, seen.text());
            let bad = grade(&t, &wrong).unwrap();
            assert!(!bad.ok(), "{}: the wrong fix passes", t.id);
            assert!(bad.passed > 0, "{}: {}", t.id, bad.text());
        }
    }
}
