//! The console output of an engine that may outlive Anvil. A pipe to Anvil breaks when Anvil
//! closes, and the engine's next log line can then end it, so such an engine writes to a file
//! and Anvil follows that file.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

/// Most of the file read at once; also the most shown of what was written while Anvil was closed.
const MAX_READ: u64 = 256 << 10;

/// Reads the lines added to a file since the last look. It holds the file open, so it stays with
/// it when the file is renamed.
pub struct Follow {
    file: File,
    at: u64,
    /// The start of a line whose end is not written yet.
    part: Vec<u8>,
    /// Drop the text up to the next line break: reading started in the middle of a line.
    skip: bool,
    max: u64,
    /// Where `save_position` writes.
    mark: PathBuf,
}

/// The file beside the output `path` that says how far Anvil has read it.
fn mark_path(path: &Path) -> PathBuf {
    path.with_extension("read")
}

/// How far the output file at `path` was read (`None`: not known).
pub fn saved_position(path: &Path) -> Option<u64> {
    std::fs::read_to_string(mark_path(path)).ok()?.trim().parse().ok()
}

impl Follow {
    /// Follow `path` from byte `from` (`None`: only what is written from now on). The file is
    /// emptied when it passes `max` bytes; its writer must append.
    pub fn open(path: &Path, from: Option<u64>, max: u64) -> std::io::Result<Follow> {
        let file = std::fs::OpenOptions::new().read(true).write(true).open(path)?;
        let len = file.metadata()?.len();
        // Past the end: the file started over since.
        let from = from.map_or(len, |f| if f > len { 0 } else { f });
        let at = from.max(len.saturating_sub(MAX_READ));
        Ok(Follow { file, at, part: Vec::new(), skip: at > from, max, mark: mark_path(path) })
    }

    /// How far the file has been read, not counting an unfinished line.
    pub fn position(&self) -> u64 {
        self.at - self.part.len() as u64
    }

    /// Keep how far the file has been read, so the next session goes on from there. Saved as lines
    /// are shown, not when Anvil closes: a crash must not show them twice.
    pub fn save_position(&self) {
        let _ = std::fs::write(&self.mark, self.position().to_string());
    }

    /// The lines finished since the last call.
    pub fn lines(&mut self) -> Vec<String> {
        let mut out = Vec::new();
        let Ok(len) = self.file.metadata().map(|m| m.len()) else { return out };
        if len < self.at {
            self.at = 0;
            self.part.clear();
        }
        let mut buf = Vec::new();
        if self.file.seek(SeekFrom::Start(self.at)).is_err() || (&self.file).take(MAX_READ).read_to_end(&mut buf).is_err() {
            return out;
        }
        self.at += buf.len() as u64;
        self.part.extend(buf);
        while let Some(end) = self.part.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = self.part.drain(..=end).collect();
            if !std::mem::take(&mut self.skip) {
                out.push(String::from_utf8_lossy(&line).trim_end_matches(['\n', '\r']).to_string());
            }
        }
        if self.at >= len && len > self.max && self.file.set_len(0).is_ok() {
            self.at = 0;
            self.part.clear();
        }
        out
    }

    /// What is left when the writer has ended: every line, and an unfinished last one.
    pub fn rest(&mut self) -> Vec<String> {
        let mut out = Vec::new();
        loop {
            let more = self.lines();
            if more.is_empty() {
                break;
            }
            out.extend(more);
        }
        if !self.part.is_empty() && !self.skip {
            out.push(String::from_utf8_lossy(&std::mem::take(&mut self.part)).into_owned());
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn appender(p: &Path) -> File {
        std::fs::OpenOptions::new().create(true).append(true).open(p).unwrap()
    }

    #[test]
    fn follows_whole_lines_and_picks_up_where_it_stopped() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("a.out");
        let mut w = appender(&p);
        let mut f = Follow::open(&p, Some(0), 1 << 20).unwrap();
        w.write_all(b"one\r\ntw").unwrap();
        assert_eq!(f.lines(), ["one"]);
        let stopped = f.position();
        assert_eq!(stopped, 5, "an unfinished line is read again");
        w.write_all(b"o\nbad \xff\nend").unwrap();
        assert_eq!(f.lines(), ["two", "bad \u{fffd}"]);
        assert_eq!(f.rest(), ["end"]);
        assert_eq!(saved_position(&p), None);
        f.save_position();
        assert_eq!(saved_position(&p), Some(std::fs::metadata(&p).unwrap().len()));
        // The next session continues, or sees only new lines when it does not know where.
        assert_eq!(Follow::open(&p, Some(stopped), 1 << 20).unwrap().rest(), ["two", "bad \u{fffd}", "end"]);
        assert!(Follow::open(&p, None, 1 << 20).unwrap().rest().is_empty());
    }

    #[test]
    fn a_long_file_starts_over_and_a_long_absence_shows_its_end() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("a.out");
        let mut w = appender(&p);
        let mut f = Follow::open(&p, Some(0), 10).unwrap();
        w.write_all(b"longer than ten\n").unwrap();
        assert_eq!(f.lines().len(), 1);
        assert_eq!(std::fs::metadata(&p).unwrap().len(), 0);
        w.write_all(b"next\n").unwrap();
        assert_eq!(f.lines(), ["next"]);

        w.write_all("0123456789\n".repeat(60_000).as_bytes()).unwrap();
        let got = Follow::open(&p, Some(0), u64::MAX).unwrap().rest();
        assert!(got.len() < 30_000 && got.iter().all(|l| l == "0123456789"), "{} whole lines", got.len());
    }
}
