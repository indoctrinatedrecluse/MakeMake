//! Payload pre-creation.
//!
//! librqbit extends every payload file to its final size with `File::set_len` while a
//! torrent initializes. On Windows that call *reserves* the whole torrent (NTFS allocates
//! the clusters up front), unless the file is marked sparse first. librqbit 9.0.1 does try
//! to mark it sparse, but its `DeviceIoControl(FSCTL_SET_SPARSE)` call passes a NULL
//! `lpBytesReturned` together with a NULL `OVERLAPPED`; Windows rejects that combination, so
//! the sparse flag is never applied and the whole payload is allocated densely.
//!
//! Measured on a real 133 GiB / 34 073-piece torrent: adding a single 66.76 GiB file
//! consumed 66.76 GiB of free space within two seconds and left the volume nearly full
//! before a single byte was downloaded.
//!
//! MakeMake therefore pre-creates the exact payload paths itself, *empty* and marked
//! sparse, before handing the torrent to librqbit:
//!
//! * `init` sees zero-length files, so the initial hash check finishes immediately instead
//!   of reading (and hashing) gigabytes of freshly created zeros;
//! * librqbit's later `set_len` then punches a hole instead of allocating, so adding a
//!   torrent stays a metadata operation no matter how large it is;
//! * bytes are allocated only as they are actually written.
//!
//! Existing files are never truncated: only paths that are missing (or empty) are created.

use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

// On Windows a junction is a reparse point, not a symlink; `file_type().is_symlink()`
// covers both in current std, but the attribute check is explicit and future-proof.
#[cfg(windows)]
use std::os::windows::fs::MetadataExt as _;

use fs4::FileExt as _;

use crate::models::TorrentDiskUsage;

/// Summary of what pre-creation touched, for logging.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Preallocated {
    /// Files created (or re-marked) by this call.
    pub files: usize,
    /// Files that already existed and were left untouched.
    pub existing: usize,
    /// Payload paths occupied by something that is not a regular file (a directory, a
    /// reparse point…). Left alone so one odd path cannot abort the whole torrent.
    pub skipped: usize,
}

/// Create `files` (path relative to `output_dir`, plus length) as empty sparse files.
///
/// Paths that already exist are left exactly as they are, so resuming, re-checking and
/// seeding over real data never loses a byte.
///
/// This performs blocking filesystem calls — one `open`/`ioctl` per payload file, which is
/// tens of thousands of syscalls for a large pack — so callers on the async runtime should
/// run it inside [`tokio::task::spawn_blocking`].
pub fn prepare_payload(output_dir: &Path, files: &[(PathBuf, u64)]) -> io::Result<Preallocated> {
    let mut summary = Preallocated::default();
    // Files of one torrent usually share a handful of directories; creating each one once
    // keeps a 20 000-file pack from issuing 20 000 redundant `create_dir_all` calls.
    let mut prepared_dirs: HashSet<PathBuf> = HashSet::new();

    for (relative, _length) in files {
        let Some(target) = safe_payload_path(output_dir, relative) else {
            summary.skipped += 1;
            continue;
        };

        if let Ok(meta) = fs::symlink_metadata(&target) {
            if meta.is_file() && !is_link_like(&meta) {
                summary.existing += 1;
                // An empty file is a placeholder (a previous add that never started):
                // make sure it carries the sparse flag so librqbit's extension is free.
                if meta.len() == 0 {
                    let _ = mark_sparse_path(&target);
                }
                continue;
            }
            // Something that is not a regular file already occupies this path. Skip it
            // rather than failing the add: librqbit reports the affected file itself.
            summary.skipped += 1;
            continue;
        }

        if let Some(parent) = target.parent() {
            if prepared_dirs.insert(parent.to_path_buf()) {
                fs::create_dir_all(parent)?;
            }
        }
        // Re-check after creating parents: a link could have been placed in the tree in
        // the meantime, and every write must stay inside `output_dir`.
        let Some(target) = safe_payload_path(output_dir, relative) else {
            summary.skipped += 1;
            continue;
        };

        let file = match OpenOptions::new()
            .create_new(true)
            .read(true)
            .write(true)
            .open(&target)
        {
            Ok(file) => file,
            // Appeared between the check and the open: leave it alone.
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {
                let regular = fs::symlink_metadata(&target)
                    .map(|meta| meta.is_file() && !is_link_like(&meta))
                    .unwrap_or(false);
                if regular {
                    summary.existing += 1;
                } else {
                    summary.skipped += 1;
                }
                continue;
            }
            Err(err) => return Err(err),
        };
        mark_sparse(&file)?;
        summary.files += 1;
    }

    Ok(summary)
}

#[cfg(windows)]
fn mark_sparse_path(path: &Path) -> io::Result<()> {
    let file = OpenOptions::new().read(true).write(true).open(path)?;
    mark_sparse(&file)
}

#[cfg(not(windows))]
fn mark_sparse_path(_path: &Path) -> io::Result<()> {
    // ftruncate-based filesystems (ext4/xfs/btrfs/apfs) allocate holes by default.
    Ok(())
}

#[cfg(windows)]
fn mark_sparse(file: &fs::File) -> io::Result<()> {
    use std::os::windows::io::AsRawHandle;

    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::System::Ioctl::FSCTL_SET_SPARSE;
    use windows::Win32::System::IO::DeviceIoControl;

    // Unlike librqbit's call, `lpBytesReturned` is a real pointer: Windows requires it
    // whenever `lpOverlapped` is NULL.
    let mut returned = 0u32;
    unsafe {
        DeviceIoControl(
            HANDLE(file.as_raw_handle()),
            FSCTL_SET_SPARSE,
            None,
            0,
            None,
            0,
            Some(&mut returned),
            None,
        )
    }
    .map_err(|err| io::Error::other(format!("cannot mark file sparse: {err}")))
}

#[cfg(not(windows))]
fn mark_sparse(_file: &fs::File) -> io::Result<()> {
    Ok(())
}

/// Sum the logical and the *allocated* size of payload files that already exist on disk.
///
/// Sparse files have a logical length equal to the finished download and an allocated size
/// equal to what has actually been written, which is exactly the distinction a user wants
/// after a torrent is added: "21 GB total, 0 bytes on disk yet".
///
/// Only metadata is queried (`GetFileInformationByHandleEx` / `SEEK_HOLE`); no payload bytes
/// are read. Blocking — run it on a blocking thread when thousands of files are involved.
pub fn measure_usage(output_dir: &Path, files: &[PathBuf]) -> TorrentDiskUsage {
    let mut usage = TorrentDiskUsage::default();

    for relative in files {
        let Some(target) = safe_payload_path(output_dir, relative) else {
            continue;
        };
        // A file that does not exist yet contributes nothing.
        let Ok(meta) = fs::symlink_metadata(&target) else {
            continue;
        };
        if !meta.is_file() || is_link_like(&meta) {
            continue;
        }
        usage.files += 1;
        usage.logical_bytes += meta.len();
        usage.allocated_bytes += allocated_size(&target).unwrap_or(meta.len());
    }

    usage
}

fn allocated_size(path: &Path) -> io::Result<u64> {
    let file = fs::File::open(path)?;
    file.allocated_size()
}

/// How much of a torrent's payload already sits in its output folder.
///
/// This is the cheap, metadata-only half of "resume instead of restart": each declared file
/// is `stat`ed and compared with its expected length. Nothing is hashed here — librqbit does
/// the real verification (SHA-1 per piece) when the torrent is added, and only downloads the
/// pieces it cannot find.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct PayloadPresence {
    /// Payload files in the current selection.
    pub files_total: usize,
    /// Files that exist on disk.
    pub files_present: usize,
    /// Files that already have their full declared length.
    pub files_complete: usize,
    /// Declared bytes of the whole selection.
    pub bytes_total: u64,
    /// Bytes that exist on disk, capped at each file's declared length.
    pub bytes_present: u64,
}

impl PayloadPresence {
    /// Every selected byte is already on disk (a verify still has to confirm the content).
    #[cfg(test)]
    pub fn is_complete(&self) -> bool {
        self.bytes_total > 0 && self.bytes_present >= self.bytes_total
    }
}

/// Stat every payload file of `files` (relative path + declared length) under `output_dir`.
///
/// Blocking: one metadata query per payload file, so callers on the async runtime should run
/// it inside [`tokio::task::spawn_blocking`] — a 20 000-file pack would otherwise stall the
/// UI polls for the duration.
pub fn measure_presence(output_dir: &Path, files: &[(PathBuf, u64)]) -> PayloadPresence {
    let mut presence = PayloadPresence::default();

    for (relative, declared) in files {
        presence.files_total += 1;
        presence.bytes_total += *declared;

        let Some(target) = safe_payload_path(output_dir, relative) else {
            continue;
        };
        let Ok(meta) = fs::symlink_metadata(&target) else {
            continue;
        };
        if !meta.is_file() || is_link_like(&meta) {
            continue;
        }

        presence.files_present += 1;
        if meta.len() >= *declared {
            presence.files_complete += 1;
        }
        presence.bytes_present += meta.len().min(*declared);
    }

    presence
}

/// Count the entries inside `output_dir` that are **not** part of `payload`.
///
/// A folder that already exists may hold an unrelated previous download, the user's own
/// files, or leftovers from a different release of the same torrent. The add dialog reports
/// this so "resume" is never a blind decision; resuming never touches those files. The walk
/// stops after `limit` hits so a folder with a million entries cannot stall the dialog.
pub fn count_foreign_entries(output_dir: &Path, payload: &[(PathBuf, u64)], limit: usize) -> usize {
    let known: HashSet<&Path> = payload.iter().map(|(path, _)| path.as_path()).collect();
    let mut foreign = 0usize;
    let mut pending: Vec<PathBuf> = vec![PathBuf::new()];

    while let Some(relative_dir) = pending.pop() {
        let Ok(entries) = fs::read_dir(output_dir.join(&relative_dir)) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            let relative = relative_dir.join(entry.file_name());
            if file_type.is_dir() {
                pending.push(relative);
                continue;
            }
            if !known.contains(relative.as_path()) {
                foreign += 1;
                if foreign >= limit {
                    return foreign;
                }
            }
        }
    }

    foreign
}

/// Delete this torrent's payload files so the download can start from zero.
///
/// "Start over" is the only destructive option of the existing-folder prompt, so it is kept
/// as narrow as possible:
///
/// * only the paths declared by the torrent metadata are considered — never the whole
///   folder, never a wildcard;
/// * only regular files inside `output_dir` are removed (directories, symlinks and reparse
///   points are left alone, so a hostile torrent cannot be used to delete something else);
/// * directories that end up empty are pruned, but `output_dir` itself always stays.
///
/// Returns how many files were actually removed.
pub fn wipe_payload(output_dir: &Path, files: &[(PathBuf, u64)]) -> io::Result<usize> {
    if !output_dir.is_dir() {
        return Ok(0);
    }

    let mut removed = 0usize;
    let mut touched_dirs: Vec<PathBuf> = Vec::new();

    for (relative, _length) in files {
        let Some(target) = safe_payload_path(output_dir, relative) else {
            continue;
        };
        let Ok(meta) = fs::symlink_metadata(&target) else {
            continue;
        };
        if !meta.file_type().is_file() || is_link_like(&meta) {
            // A directory (or a link) on a payload path is not ours to delete.
            continue;
        }

        match fs::remove_file(&target) {
            Ok(()) => {
                removed += 1;
                if let Some(parent) = target.parent() {
                    touched_dirs.push(parent.to_path_buf());
                }
            }
            // Already gone: nothing to do.
            Err(err) if err.kind() == io::ErrorKind::NotFound => {}
            Err(err) => return Err(err),
        }
    }

    // Deepest first, so `pack/disc1` can be pruned once its files are gone.
    touched_dirs.sort_by_key(|dir| std::cmp::Reverse(dir.components().count()));
    touched_dirs.dedup();
    for dir in touched_dirs {
        prune_empty_dirs(output_dir, dir);
    }

    Ok(removed)
}

/// Remove `dir` and its now-empty ancestors, stopping at (and never deleting) `root`.
fn prune_empty_dirs(root: &Path, dir: PathBuf) {
    let mut current = dir;
    while current != root && current.starts_with(root) {
        match fs::symlink_metadata(&current) {
            Ok(meta) if meta.is_dir() && !is_link_like(&meta) => {}
            // Never follow or remove a link/junction, and do not walk past it.
            _ => break,
        }
        if fs::remove_dir(&current).is_err() {
            // Not empty (or not removable): its parents are not empty either.
            break;
        }
        match current.parent() {
            Some(parent) => current = parent.to_path_buf(),
            None => break,
        }
    }
}

/// A symlink or (on Windows) any reparse point such as a directory junction.
fn is_link_like(meta: &fs::Metadata) -> bool {
    if meta.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return true;
        }
    }
    false
}

/// Resolve `relative` under `root`, refusing anything that could leave `root`.
///
/// Checks two things that lexical validation alone misses:
/// * every component must be a plain name (no `..`, root, or drive prefix);
/// * no existing prefix — intermediate directory or the target itself — may be a symlink or
///   Windows reparse point, because deleting or creating through one would act on a path
///   outside the torrent's folder.
///
/// Returns the joined path only when it is safe to touch. A missing sub-path is fine: it
/// simply does not exist yet (or any more).
fn safe_payload_path(root: &Path, relative: &Path) -> Option<PathBuf> {
    let component_count = relative.components().count();
    if component_count == 0 {
        return None;
    }
    for component in relative.components() {
        match component {
            Component::Normal(_) => {}
            // `..`, a root, a drive prefix or `.` is never a legitimate payload component.
            _ => return None,
        }
    }

    let mut current = root.to_path_buf();
    for (index, component) in relative.components().enumerate() {
        current.push(component);
        match fs::symlink_metadata(&current) {
            Ok(meta) => {
                if is_link_like(&meta) {
                    return None;
                }
                let is_last = index + 1 == component_count;
                if !is_last && !meta.is_dir() {
                    return None;
                }
            }
            // Nothing below a missing component can exist yet.
            Err(err) if err.kind() == io::ErrorKind::NotFound => break,
            Err(_) => return None,
        }
    }
    Some(root.join(relative))
}

/// One finished (or running) payload wipe.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct PurgeSummary {
    /// Files that are gone (or were already gone).
    pub removed: usize,
    /// Files that could not be deleted (still open in another program, read-only, …).
    pub failed: usize,
    /// The per-torrent folder itself was removed because nothing is left in it.
    pub dir_removed: bool,
    /// First deletion error, for the UI ("file is open in another program").
    pub first_error: Option<String>,
}

/// How often a locked file is retried before it is reported as failed.
///
/// Windows reports `ERROR_SHARING_VIOLATION` while *any* other process holds the file open —
/// a media player, Explorer's thumbnailer, an antivirus scanner. Those handles are usually
/// released within a few hundred milliseconds, so a short backoff turns most of them into a
/// success instead of the silent `warn!`-and-leave-it-behaviour librqbit has.
const PURGE_ATTEMPTS: u32 = 5;

/// Delete a torrent's payload files (and then its now-empty folders) without ever blocking
/// the async runtime, and report what actually happened.
///
/// This is the "Purge Monolith & Files" implementation. It deliberately does **not** go
/// through `Session::delete(id, delete_files = true)`: librqbit runs that deletion inline on
/// a runtime worker (freezing the window for a big pack), gives up on the first sharing
/// violation, and reports nothing back to the caller.
///
/// Only the paths the torrent itself declares are touched — never the whole folder, never a
/// wildcard — and only regular files are removed (see [`is_safe_child`]).
///
/// `progress` is incremented once per payload file processed, so a background caller can show
/// "deleting 4 512 / 20 000 files".
pub fn purge_payload(
    output_dir: &Path,
    files: &[(PathBuf, u64)],
    progress: &AtomicUsize,
) -> io::Result<PurgeSummary> {
    let mut summary = PurgeSummary::default();

    if !output_dir.is_dir() {
        // Nothing was ever written (or someone else already erased it).
        return Ok(summary);
    }

    let mut touched_dirs: Vec<PathBuf> = Vec::new();

    for (relative, _length) in files {
        let Some(target) = safe_payload_path(output_dir, relative) else {
            progress.fetch_add(1, Ordering::Relaxed);
            continue;
        };
        progress.fetch_add(1, Ordering::Relaxed);

        match fs::symlink_metadata(&target) {
            Ok(meta) if meta.file_type().is_file() && !is_link_like(&meta) => {}
            // Already gone, or something that is not ours to delete.
            _ => continue,
        }

        match remove_with_retries(&target) {
            Ok(()) => {
                summary.removed += 1;
                if let Some(parent) = target.parent() {
                    touched_dirs.push(parent.to_path_buf());
                }
            }
            Err(err) => {
                summary.failed += 1;
                if summary.first_error.is_none() {
                    summary.first_error = Some(format!("{}: {err}", target.display()));
                }
            }
        }
    }

    // Deepest first, so `pack/disc1` can be pruned once its files are gone.
    touched_dirs.sort_by_key(|dir| std::cmp::Reverse(dir.components().count()));
    touched_dirs.dedup();
    for dir in touched_dirs {
        prune_empty_dirs(output_dir, dir);
    }

    // The per-torrent folder itself: only a real directory, only if it is completely empty,
    // and only after a few retries (a Windows file that was just deleted can still be
    // "delete pending" for a moment, which makes `remove_dir` fail with ERROR_DIR_NOT_EMPTY).
    let output_is_real_dir = fs::symlink_metadata(output_dir)
        .map(|meta| meta.is_dir() && !is_link_like(&meta))
        .unwrap_or(false);
    if summary.failed == 0 && output_is_real_dir {
        for attempt in 0..PURGE_ATTEMPTS {
            match fs::remove_dir(output_dir) {
                Ok(()) => {
                    summary.dir_removed = true;
                    break;
                }
                Err(err) if err.kind() == io::ErrorKind::NotFound => {
                    summary.dir_removed = true;
                    break;
                }
                Err(_) => {
                    // Not empty (foreign files) or still settling: give it a moment.
                    std::thread::sleep(Duration::from_millis(40 * u64::from(attempt + 1)));
                }
            }
        }
    }

    Ok(summary)
}

/// Remove one file, retrying while another process still holds a handle to it.
fn remove_with_retries(target: &Path) -> io::Result<()> {
    let mut delay = Duration::from_millis(25);
    let mut last = None;

    for attempt in 0..PURGE_ATTEMPTS {
        match fs::remove_file(target) {
            Ok(()) => return Ok(()),
            // Somebody else removed it first: that is a success for us.
            Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(err) => {
                last = Some(err);
                if attempt + 1 < PURGE_ATTEMPTS {
                    std::thread::sleep(delay);
                    delay *= 2;
                }
            }
        }
    }

    Err(last.unwrap_or_else(|| io::Error::other("could not delete the file")))
}

/// The purge walker gets its own test module: it is the one place that deletes user data.
#[cfg(test)]
mod purge_tests {
    use super::*;

    /// The purge path must erase the torrent's own files, prune its folders, drop the
    /// per-torrent folder when nothing is left — and never touch a foreign file.
    #[test]
    fn purge_removes_the_payload_and_the_empty_torrent_folder() {
        let root = std::env::temp_dir().join(format!("makemake-purge-{}", std::process::id()));
        fs::remove_dir_all(&root).ok();
        let output = root.join("monolith");
        fs::create_dir_all(output.join("disc1")).unwrap();
        fs::create_dir_all(output.join("disc2")).unwrap();

        fs::write(output.join("disc1/a.bin"), vec![1u8; 64]).unwrap();
        fs::write(output.join("disc2/b.bin"), vec![2u8; 64]).unwrap();

        let files = vec![
            (PathBuf::from("disc1/a.bin"), 64u64),
            (PathBuf::from("disc2/b.bin"), 64u64),
            (PathBuf::from("never-written.bin"), 64u64),
        ];

        let progress = AtomicUsize::new(0);
        let summary = purge_payload(&output, &files, &progress).unwrap();

        assert_eq!(summary.removed, 2);
        assert_eq!(summary.failed, 0);
        assert_eq!(summary.first_error, None);
        assert!(summary.dir_removed, "an empty torrent folder must go too");
        assert_eq!(progress.load(Ordering::Relaxed), 3);
        assert!(!output.exists());
        assert!(root.is_dir(), "the download folder itself stays");

        fs::remove_dir_all(&root).ok();
    }

    /// A folder that still holds somebody else's files keeps its torrent folder, and the walk
    /// reports what it actually erased instead of pretending the purge was complete.
    #[test]
    fn purge_keeps_the_folder_when_foreign_files_remain() {
        let root = std::env::temp_dir().join(format!("makemake-purge-keep-{}", std::process::id()));
        fs::remove_dir_all(&root).ok();
        let output = root.join("monolith");
        fs::create_dir_all(&output).unwrap();
        fs::write(output.join("ours.bin"), vec![3u8; 32]).unwrap();
        fs::write(output.join("theirs.txt"), b"keep me").unwrap();

        let files = vec![(PathBuf::from("ours.bin"), 32u64)];
        let progress = AtomicUsize::new(0);
        let summary = purge_payload(&output, &files, &progress).unwrap();

        assert_eq!(summary.removed, 1);
        assert!(!summary.dir_removed);
        assert!(output.join("theirs.txt").is_file());
        assert!(!output.join("ours.bin").exists());

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn purge_is_harmless_when_the_payload_never_existed() {
        let root = std::env::temp_dir().join(format!("makemake-purge-none-{}", std::process::id()));
        fs::remove_dir_all(&root).ok();

        let files = vec![(PathBuf::from("a.bin"), 1u64)];
        let progress = AtomicUsize::new(0);
        let summary = purge_payload(&root, &files, &progress).unwrap();

        assert_eq!(summary, PurgeSummary::default());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creates_missing_files_and_keeps_existing_data() {
        let root = std::env::temp_dir().join(format!("makemake-sparse-{}", std::process::id()));
        fs::remove_dir_all(&root).ok();
        fs::create_dir_all(&root).unwrap();

        // A file that already holds real bytes must never be touched.
        let existing = root.join("season/keep.bin");
        fs::create_dir_all(existing.parent().unwrap()).unwrap();
        fs::write(&existing, b"payload").unwrap();

        let files = vec![
            (PathBuf::from("movie.mkv"), 8u64 * 1024 * 1024 * 1024),
            (PathBuf::from("season/keep.bin"), 7u64),
            (PathBuf::from("season/new.bin"), 1024u64),
        ];

        let summary = prepare_payload(&root, &files).unwrap();
        assert_eq!(summary.files, 2, "two files should be created");
        assert_eq!(summary.existing, 1, "the existing file is left alone");

        assert!(root.join("movie.mkv").is_file());
        assert_eq!(fs::metadata(root.join("movie.mkv")).unwrap().len(), 0);
        assert_eq!(fs::metadata(root.join("season/new.bin")).unwrap().len(), 0);
        assert_eq!(fs::read(&existing).unwrap(), b"payload");

        // Idempotent: a second pass only reports the files as existing.
        let again = prepare_payload(&root, &files).unwrap();
        assert_eq!(again.files, 0);
        assert_eq!(again.existing, 3);

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn a_directory_on_a_payload_path_is_skipped_not_fatal() {
        let root =
            std::env::temp_dir().join(format!("makemake-sparse-skip-{}", std::process::id()));
        fs::remove_dir_all(&root).ok();
        fs::create_dir_all(&root).unwrap();

        // A directory squatting on a payload path must not abort the whole payload: the
        // remaining files still have to be pre-created, otherwise they get allocated densely.
        fs::create_dir_all(root.join("taken")).unwrap();

        let files = vec![
            (PathBuf::from("taken"), 5u64),
            (PathBuf::from("free.bin"), 9u64),
        ];

        let summary = prepare_payload(&root, &files).unwrap();
        assert_eq!(summary.skipped, 1);
        assert_eq!(summary.files, 1);
        assert_eq!(summary.existing, 0);
        assert!(root.join("free.bin").is_file());

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn measure_usage_separates_logical_from_allocated_bytes() {
        let root = std::env::temp_dir().join(format!("makemake-usage-{}", std::process::id()));
        fs::remove_dir_all(&root).ok();
        fs::create_dir_all(&root).unwrap();

        // 4 KiB of real data…
        fs::write(root.join("real.bin"), vec![7u8; 4096]).unwrap();
        // …and a 64 MiB payload placeholder that holds nothing.
        let placeholder = root.join("sparse.bin");
        let file = OpenOptions::new()
            .create(true)
            .write(true)
            .open(&placeholder)
            .unwrap();
        mark_sparse(&file).unwrap();
        file.set_len(64 * 1024 * 1024).unwrap();
        drop(file);

        let usage = measure_usage(
            &root,
            &[
                PathBuf::from("real.bin"),
                PathBuf::from("sparse.bin"),
                // Never created: contributes nothing.
                PathBuf::from("missing.bin"),
            ],
        );

        assert_eq!(usage.files, 2);
        assert_eq!(usage.logical_bytes, 4096 + 64 * 1024 * 1024);
        assert!(usage.allocated_bytes >= 4096, "real data must be counted");
        assert!(
            usage.allocated_bytes < 8 * 1024 * 1024,
            "the sparse placeholder must stay unallocated, got {}",
            usage.allocated_bytes
        );

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn nested_directories_are_created_once_per_directory() {
        let root =
            std::env::temp_dir().join(format!("makemake-sparse-nested-{}", std::process::id()));
        fs::remove_dir_all(&root).ok();
        fs::create_dir_all(&root).unwrap();

        let files = vec![
            (PathBuf::from("pack/disc1/a.bin"), 1u64),
            (PathBuf::from("pack/disc1/b.bin"), 1u64),
            (PathBuf::from("pack/disc2/c.bin"), 1u64),
        ];

        let summary = prepare_payload(&root, &files).unwrap();
        assert_eq!(summary.files, 3);
        assert!(root.join("pack/disc1/a.bin").is_file());
        assert!(root.join("pack/disc2/c.bin").is_file());

        fs::remove_dir_all(&root).ok();
    }

    /// The pre-flight that decides whether the add dialog has to ask about an existing
    /// folder: missing, partial and complete files must be told apart.
    #[test]
    fn presence_separates_missing_partial_and_complete_files() {
        let root = std::env::temp_dir().join(format!("makemake-presence-{}", std::process::id()));
        fs::remove_dir_all(&root).ok();
        fs::create_dir_all(&root).unwrap();

        fs::write(root.join("done.bin"), vec![1u8; 10]).unwrap();
        fs::write(root.join("half.bin"), vec![1u8; 4]).unwrap();

        let files = vec![
            (PathBuf::from("done.bin"), 10u64),
            (PathBuf::from("half.bin"), 10u64),
            (PathBuf::from("missing.bin"), 10u64),
        ];

        let presence = measure_presence(&root, &files);
        assert_eq!(presence.files_total, 3);
        assert_eq!(presence.files_present, 2);
        assert_eq!(presence.files_complete, 1);
        assert_eq!(presence.bytes_total, 30);
        // 10 from the complete file, 4 from the truncated one — never more than declared.
        assert_eq!(presence.bytes_present, 14);
        assert!(!presence.is_complete());

        // Nothing exists yet: the common case gets a zeroed answer, not an error.
        let absent = measure_presence(&root.join("nope"), &files);
        assert_eq!(absent.files_present, 0);
        assert_eq!(absent.bytes_present, 0);
        assert_eq!(absent.files_total, 3);

        fs::remove_dir_all(&root).ok();
    }

    /// A folder that already exists may hold unrelated data; that number is what the add
    /// dialog shows so "resume" is an informed decision.
    #[test]
    fn foreign_entries_exclude_the_payload() {
        let root = std::env::temp_dir().join(format!("makemake-foreign-{}", std::process::id()));
        fs::remove_dir_all(&root).ok();
        fs::create_dir_all(root.join("pack")).unwrap();

        fs::write(root.join("pack/a.bin"), b"a").unwrap();
        fs::write(root.join("pack/readme.txt"), b"not part of the torrent").unwrap();
        fs::write(root.join("stray.bin"), b"?!" as &[u8]).unwrap();

        let payload = vec![(PathBuf::from("pack/a.bin"), 1u64)];
        assert_eq!(count_foreign_entries(&root, &payload, 100), 2);
        // The cap is honoured instead of walking everything.
        assert_eq!(count_foreign_entries(&root, &payload, 1), 1);

        fs::remove_dir_all(&root).ok();
    }

    /// "Start over" may only erase the torrent's own payload, never the rest of the folder.
    #[test]
    fn wipe_removes_only_the_torrents_own_files() {
        let root = std::env::temp_dir().join(format!("makemake-wipe-{}", std::process::id()));
        fs::remove_dir_all(&root).ok();
        fs::create_dir_all(root.join("pack/empty")).unwrap();

        fs::write(root.join("pack/movie.mkv"), vec![7u8; 32]).unwrap();
        fs::write(root.join("pack/notes.txt"), b"keep me").unwrap();
        fs::write(root.join("stray.bin"), b"keep me too").unwrap();

        let files = vec![
            (PathBuf::from("pack/movie.mkv"), 32u64),
            (PathBuf::from("pack/empty"), 0u64),
        ];

        assert_eq!(wipe_payload(&root, &files).unwrap(), 1);
        assert!(
            !root.join("pack/movie.mkv").exists(),
            "payload must be gone"
        );
        assert!(
            root.join("pack/notes.txt").is_file(),
            "foreign files must survive"
        );
        assert!(root.join("stray.bin").is_file());
        assert!(
            root.join("pack/empty").is_dir(),
            "a directory is never deleted"
        );
        assert!(root.is_dir(), "the payload folder itself always stays");

        // Idempotent: a second pass finds nothing to delete.
        assert_eq!(wipe_payload(&root, &files).unwrap(), 0);

        fs::remove_dir_all(&root).ok();
    }

    /// A hostile payload path must never turn into a delete outside the torrent's folder.
    #[test]
    fn wipe_refuses_paths_outside_the_output_folder() {
        let root =
            std::env::temp_dir().join(format!("makemake-wipe-escape-{}", std::process::id()));
        fs::remove_dir_all(&root).ok();
        let output = root.join("torrent");
        fs::create_dir_all(&output).unwrap();

        let victim = root.join("victim.txt");
        fs::write(&victim, b"do not delete").unwrap();

        let files = vec![
            (PathBuf::from("../victim.txt"), 12u64),
            (PathBuf::from("nested/../../victim.txt"), 12u64),
        ];

        assert_eq!(wipe_payload(&output, &files).unwrap(), 0);
        assert!(victim.is_file(), "the escape attempt must be ignored");

        fs::remove_dir_all(&root).ok();
    }

    #[cfg(unix)]
    fn link_dir(target: &Path, link: &Path) -> io::Result<()> {
        std::os::unix::fs::symlink(target, link)
    }

    #[cfg(windows)]
    fn link_dir(target: &Path, link: &Path) -> io::Result<()> {
        std::os::windows::fs::symlink_dir(target, link)
    }

    /// A link/junction placed inside the torrent folder must not let a payload path write to,
    /// measure, or delete anything outside the folder.
    #[test]
    fn links_inside_the_payload_folder_cannot_escape_the_root() {
        let root =
            std::env::temp_dir().join(format!("makemake-link-escape-{}", std::process::id()));
        fs::remove_dir_all(&root).ok();
        let outside = root.join("outside");
        let output = root.join("torrent");
        fs::create_dir_all(&outside).unwrap();
        fs::create_dir_all(&output).unwrap();
        fs::write(outside.join("victim.txt"), b"keep me").unwrap();

        // Creating a directory link needs Developer Mode or elevation on Windows; skip the
        // test rather than failing when the platform refuses.
        if link_dir(&outside, &output.join("link")).is_err() {
            fs::remove_dir_all(&root).ok();
            return;
        }

        let prepared = prepare_payload(&output, &[(PathBuf::from("link/new.bin"), 10)]).unwrap();
        assert_eq!(prepared.files, 0, "must not create a file through a link");
        assert!(!outside.join("new.bin").exists());

        let files = vec![(PathBuf::from("link/victim.txt"), 7u64)];
        assert_eq!(
            measure_presence(&output, &files).files_present,
            0,
            "must not report files behind a link as payload"
        );
        assert_eq!(
            measure_usage(&output, &[PathBuf::from("link/victim.txt")]).files,
            0
        );
        assert_eq!(wipe_payload(&output, &files).unwrap(), 0);
        let summary = purge_payload(&output, &files, &AtomicUsize::new(0)).unwrap();
        assert_eq!(summary.removed, 0);
        assert!(outside.join("victim.txt").is_file(), "victim must survive");
        assert!(
            fs::symlink_metadata(output.join("link")).is_ok(),
            "the link itself is left alone"
        );

        fs::remove_dir_all(&root).ok();
    }
}
