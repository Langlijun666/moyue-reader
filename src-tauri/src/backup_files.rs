use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

static NEXT_BACKUP: AtomicU64 = AtomicU64::new(0);

pub fn write_backup_file(folder: &Path, label: &str, bytes: &[u8]) -> io::Result<PathBuf> {
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(io::Error::other)?
        .as_nanos();
    let sequence = NEXT_BACKUP.fetch_add(1, Ordering::Relaxed);
    let name = format!("moyue-{label}-{timestamp}-{}-{sequence}.zip", std::process::id());
    let path = folder.join(&name);
    let temporary = folder.join(format!("{name}.tmp"));
    let mut file = OpenOptions::new().write(true).create_new(true).open(&temporary)?;
    let written = file.write_all(bytes).and_then(|()| file.sync_all());
    drop(file);
    if let Err(error) = written.and_then(|()| fs::rename(&temporary, &path)) {
        let _ = fs::remove_file(&temporary);
        return Err(error);
    }
    prune_backups(folder, &path, 8);
    Ok(path)
}

fn backup_order(path: &Path) -> Option<(u128, u64)> {
    let name = path.file_name()?.to_str()?.strip_suffix(".zip")?;
    let suffix = ["moyue-pre-restore-", "moyue-manual-", "moyue-auto-"]
        .into_iter()
        .find_map(|prefix| name.strip_prefix(prefix))?;
    let parts: Vec<_> = suffix.split('-').collect();
    match parts.as_slice() {
        [seconds] => Some((seconds.parse::<u128>().ok()?.checked_mul(1_000_000_000)?, 0)),
        [nanos, pid, sequence] => {
            pid.parse::<u32>().ok()?;
            Some((nanos.parse().ok()?, sequence.parse().ok()?))
        }
        _ => None,
    }
}

fn prune_backups(folder: &Path, newest: &Path, keep: usize) {
    let Ok(entries) = fs::read_dir(folder) else {
        return;
    };
    let mut backups: Vec<_> = entries
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_file()))
        .filter_map(|entry| {
            let path = entry.path();
            let order = backup_order(&path)?;
            Some((path, order))
        })
        .collect();
    backups.sort_unstable_by(|(left, a), (right, b)| a.cmp(b).then(left.cmp(right)));
    let expired = backups.len().saturating_sub(keep);
    for (path, _) in backups.iter().filter(|(path, _)| path != newest).take(expired) {
        let _ = fs::remove_file(path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_newest_eight_across_backup_kinds() {
        struct Scratch(PathBuf);
        impl Drop for Scratch {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }

        let timestamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = Scratch(std::env::temp_dir().join(format!("moyue-backup-test-{}-{timestamp}", std::process::id())));
        fs::create_dir(&dir.0).unwrap();
        for index in 1..=8 {
            let kind = ["manual", "auto", "pre-restore"][index % 3];
            fs::write(dir.0.join(format!("moyue-{kind}-{index}.zip")), b"legacy").unwrap();
        }
        let unrelated = dir.0.join("other.zip");
        fs::write(&unrelated, b"other").unwrap();

        let first = write_backup_file(&dir.0, "auto", b"latest auto").unwrap();
        let second = write_backup_file(&dir.0, "manual", b"latest manual").unwrap();
        assert_ne!(first, second);
        assert_eq!(fs::read(first).unwrap(), b"latest auto");
        assert_eq!(fs::read(second).unwrap(), b"latest manual");
        assert!(!dir.0.join("moyue-auto-1.zip").exists());
        assert!(!dir.0.join("moyue-pre-restore-2.zip").exists());
        assert!(dir.0.join("moyue-manual-3.zip").exists());
        assert!(unrelated.is_file());
        let count = fs::read_dir(&dir.0).unwrap().map(Result::unwrap).count();
        assert_eq!(count, 9);
    }
}
