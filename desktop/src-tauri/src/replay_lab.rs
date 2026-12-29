//! Standalone development window for Linux and Windows debug builds. No engine, network or Steam login.
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::{ErrorKind, Read},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Mutex, RwLock},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

type Result<T> = std::result::Result<T, String>;
const IO_ERROR: &str = "storage";
const INVALID: &str = "invalid";
const DAMAGED: &str = "damaged";
const BUSY: &str = "busy";
const NOT_FOUND: &str = "notFound";
const IMPORTED: &str = "import-v1.json";
const TRASH: &str = ".delete-";
/// Unfinished import. It never becomes part of the library.
const BACKUP: &str = ".previous-";
const PARTIAL: &str = ".import-";
/// Far beyond the reader's time limit, so an import under way in another window is never removed.
const ABANDONED: Duration = Duration::from_secs(60 * 60);
/// Largest integer that the interface can represent without rounding.
const MAX_ID: u64 = (1 << 53) - 1;
static IMPORT: RwLock<()> = RwLock::new(());

#[derive(Serialize, Deserialize)]
pub struct Summary {
    version: u32,
    #[serde(rename = "match")]
    id: u64,
    build: u32,
    ticks: u32,
    hz: u32,
    heroes: Vec<(u32, u32)>,
    deaths: Vec<u32>,
    #[serde(rename = "deathCounts")]
    death_counts: [u32; 13],
    date: Option<u64>,
}

/// When the app imported the match, in Unix seconds. Never the match date.
#[derive(Serialize, Deserialize)]
struct Imported {
    #[serde(rename = "importedAt")]
    at: u64,
}

#[derive(Serialize)]
pub struct Entry {
    #[serde(flatten)]
    summary: Summary,
    #[serde(rename = "importedAt")]
    imported_at: Option<u64>,
    pauses: Option<Vec<(u32, u32)>>,
    bytes: u64,
    stamp: String,
}

#[derive(Serialize)]
pub struct Broken {
    #[serde(rename = "match")]
    id: u64,
    bytes: u64,
    stamp: String,
}

#[derive(Serialize, Default)]
pub struct Listing {
    matches: Vec<Entry>,
    broken: Vec<Broken>,
    bytes: u64,
    pending: bool,
    account: u32,
    legacy: bool,
    recovered: usize,
}

fn open_regular(path: &Path) -> std::io::Result<File> {
    let meta = fs::symlink_metadata(path)?;
    if !meta.is_file() {
        return Err(std::io::Error::new(ErrorKind::InvalidInput, "not a regular file"));
    }
    File::open(path)
}

fn managed_dir(root: &Path, id: u64) -> Result<PathBuf> {
    if !valid_id(id) {
        return Err("badId".into());
    }
    let dir = root.join(id.to_string());
    let meta = fs::symlink_metadata(&dir).map_err(|e| match e.kind() {
        ErrorKind::NotFound => NOT_FOUND,
        _ => IO_ERROR,
    })?;
    if !meta.is_dir() {
        return Err("link".into());
    }
    Ok(dir)
}

fn copy_stamp(dir: &Path, bytes: u64) -> String {
    let mtime = fs::symlink_metadata(dir)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_nanos());
    let imported = read_imported(dir).unwrap_or(0);
    format!("{imported}:{mtime}:{bytes}")
}

fn read_summary(dir: &Path) -> Result<Summary> {
    let file = open_regular(&dir.join("summary.json")).map_err(|_| INVALID)?;
    let s: Summary = serde_json::from_reader(file.take(1024 * 1024)).map_err(|_| INVALID)?;
    if s.version != 1
        || !valid_id(s.id)
        || s.hz != 64
        || !(1..=1_000_000).contains(&s.ticks)
        || s.heroes.len() != 12
        || !s
            .heroes
            .iter()
            .enumerate()
            .all(|(i, &(slot, hero))| slot == i as u32 + 1 && hero > 0)
        || s.deaths.iter().any(|&t| t > s.ticks)
        || !s.deaths.is_sorted()
        || s.death_counts.iter().map(|&v| u64::from(v)).sum::<u64>() != s.deaths.len() as u64
        || !fs::symlink_metadata(dir.join("frames.jsonl"))
            .is_ok_and(|m| m.is_file() && m.len() > 0)
    {
        return Err(INVALID.into());
    }
    Ok(s)
}

fn read_match(root: &Path, id: u64) -> Result<Summary> {
    let dir = managed_dir(root, id)?;
    let s = read_summary(&dir)?;
    if s.id != id {
        return Err(INVALID.into());
    }
    Ok(s)
}

fn read_imported(dir: &Path) -> Option<u64> {
    let file = open_regular(&dir.join(IMPORTED)).ok()?;
    let row: Imported = serde_json::from_reader(file.take(1024)).ok()?;
    Some(row.at)
}

fn write_imported(dir: &Path) -> Result<()> {
    let at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "clock")?
        .as_secs();
    let text = serde_json::to_vec(&Imported { at }).map_err(|_| IO_ERROR)?;
    fs::write(dir.join(IMPORTED), text).map_err(|_| IO_ERROR.into())
}

/// None when the reader did not record the match clock, or the file is damaged.
fn read_pauses(dir: &Path, ticks: u32) -> Option<Vec<(u32, u32)>> {
    let mut text = String::new();
    let file = open_regular(&dir.join("clock-v1.jsonl")).ok()?;
    file.take(1 << 20).read_to_string(&mut text).ok()?;
    let mut pauses: Vec<(u32, u32)> = vec![];
    for line in text.lines().filter(|l| !l.is_empty()) {
        let (kind, start, end): (String, u32, u32) = serde_json::from_str(line).ok()?;
        let last = pauses.last().map_or(0, |p| p.1);
        if kind != "pause" || start < last || end <= start || end > ticks {
            return None;
        }
        pauses.push((start, end));
    }
    Some(pauses)
}

/// Bytes in a folder. Links are neither followed nor counted.
fn folder_size(dir: &Path) -> u64 {
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    entries
        .flatten()
        .map(|e| match e.metadata() {
            Ok(m) if m.is_dir() => folder_size(&e.path()),
            Ok(m) if m.is_file() => m.len(),
            _ => 0,
        })
        .sum()
}

/// Match ID of a managed folder name. Rejects forms such as "007" and "+7".
fn folder_id(name: &std::ffi::OsStr) -> Option<u64> {
    let name = name.to_str()?;
    let id = name.parse().ok()?;
    (valid_id(id) && id.to_string() == name).then_some(id)
}

fn valid_id(id: u64) -> bool {
    (1..=MAX_ID).contains(&id)
}

fn list(root: &Path) -> Result<Listing> {
    let mut out = Listing::default();
    let entries = match fs::read_dir(root) {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(out),
        entries => entries.map_err(|_| IO_ERROR)?,
    };
    out.bytes = folder_size(root);
    for entry in entries {
        let entry = entry.map_err(|_| IO_ERROR)?;
        let Some(id) = folder_id(&entry.file_name()) else {
            continue;
        };
        let kind = entry.file_type().map_err(|_| IO_ERROR)?;
        if kind.is_file() {
            continue;
        }
        let dir = entry.path();
        if !kind.is_dir() {
            out.broken.push(Broken {
                id,
                bytes: 0,
                stamp: copy_stamp(&dir, 0),
            });
            continue;
        }
        let bytes = folder_size(&dir);
        let stamp = copy_stamp(&dir, bytes);
        match read_match(root, id) {
            Ok(summary) => out.matches.push(Entry {
                imported_at: read_imported(&dir),
                pauses: read_pauses(&dir, summary.ticks),
                summary,
                bytes,
                stamp,
            }),
            _ => out.broken.push(Broken { id, bytes, stamp }),
        }
    }
    out.matches.sort_by_key(|e| std::cmp::Reverse(e.summary.id));
    out.broken.sort_by_key(|b| std::cmp::Reverse(b.id));
    Ok(out)
}

/// Finish deletions and remove imports that were interrupted. Call with the library lock held.
fn sweep(root: &Path) {
    sweep_at(root, SystemTime::now());
}

fn sweep_at(root: &Path, now: SystemTime) {
    for entry in fs::read_dir(root).into_iter().flatten().flatten() {
        let name = entry.file_name();
        let name = name.to_str().unwrap_or_default();
        let abandoned = || {
            let changed = entry.metadata().and_then(|m| m.modified()).ok();
            changed.and_then(|t| now.duration_since(t).ok()).is_some_and(|age| age > ABANDONED)
        };
        let trash = name.starts_with(TRASH) || (name.starts_with(PARTIAL) && abandoned());
        if trash && entry.file_type().is_ok_and(|t| t.is_dir()) {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

#[cfg(test)]
fn delete(root: &Path, id: u64) -> Result<()> {
    delete_copy(root, id, None)
}

fn delete_copy(root: &Path, id: u64, expected: Option<&str>) -> Result<()> {
    if !valid_id(id) {
        return Err("badId".into());
    }
    let _guard = IMPORT.try_write().map_err(|_| BUSY)?;
    let _lock = library_lock(root)?;
    recover(root)?;
    remove_match(root, id, expected)
}

fn remove_match(root: &Path, id: u64, expected: Option<&str>) -> Result<()> {
    let dir = managed_dir(root, id)?;
    if let Some(expected) = expected {
        let bytes = folder_size(&dir);
        if copy_stamp(&dir, bytes) != expected {
            return Err("changed".into());
        }
    }
    sweep(root);
    if root.join(format!("{BACKUP}{id}")).try_exists().map_err(|_| IO_ERROR)? {
        return Err("locked".into());
    }
    // Renaming first removes the whole match from the library or nothing at all.
    let trash = root.join(format!("{TRASH}{id}"));
    fs::rename(&dir, &trash).map_err(|_| "locked")?;
    fs::remove_dir_all(&trash).map_err(|_| "partial".into())
}

fn reader_error(code: Option<i32>) -> &'static str {
    match code {
        Some(10) => "incomplete",
        Some(11) => "unsupported",
        Some(12) => "mode",
        Some(13) => "write",
        _ => INVALID,
    }
}

fn find_reader() -> Result<PathBuf> {
    if let Some(env) = std::env::var_os("JJ_READER").filter(|v| !v.is_empty()) {
        return Ok(PathBuf::from(env));
    }
    let java_bin = if cfg!(windows) {
        "runtime/bin/java.exe"
    } else {
        "runtime/bin/java"
    };
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for candidate in [dir.join("reader"), dir.join("resources").join("reader")] {
                if candidate.join(java_bin).is_file() {
                    return Ok(candidate);
                }
            }
        }
    }
    Err("reader".into())
}

#[cfg(windows)]
fn active_account() -> Option<u32> {
    use windows_sys::Win32::System::Registry::{
        RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD,
    };
    let key: Vec<u16> = r"Software\Valve\Steam\ActiveProcess".encode_utf16().chain([0]).collect();
    let value: Vec<u16> = "ActiveUser".encode_utf16().chain([0]).collect();
    let mut account = 0u32;
    let mut size = 4u32;
    // SAFETY: both strings are NUL terminated and the buffer holds one DWORD.
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER, key.as_ptr(), value.as_ptr(), RRF_RT_REG_DWORD,
            std::ptr::null_mut(), std::ptr::addr_of_mut!(account).cast(), &mut size,
        )
    };
    (status == 0 && size == 4 && account != 0).then_some(account)
}

#[cfg(not(windows))]
fn active_account() -> Option<u32> {
    None
}

fn convert(source: &Path, out: &Path, account: u32) -> Result<Summary> {
    let mut input = File::open(source).map_err(|_| "open")?;
    let meta = input.metadata().map_err(|_| IO_ERROR)?;
    let mut magic = [0; 8];
    if !meta.is_file()
        || meta.len() > 1_500_000_000
        || input.read_exact(&mut magic).is_err()
        || magic != *b"PBDEMS2\0"
    {
        return Err("format".into());
    }
    let root = find_reader()?;
    let mut java = Command::new(root.join("runtime/bin/java"));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        java.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    java.env_remove("JJ_REPLAY_ACCOUNT");
    if account != 0 {
        java.env("JJ_REPLAY_ACCOUNT", account.to_string());
    }
    let mut child = java
        .args(["-XX:+UseSerialGC", "-Xmx384m", "-cp"])
        .arg(std::env::join_paths([root.join("lib"), root.join("lib/*")]).map_err(|_| IO_ERROR)?)
        .arg("Replay")
        // Java on Windows loses argument characters outside the system code page.
        .env("JJ_REPLAY_DEM", source)
        .env("JJ_REPLAY_OUT", out)
        .stdin(Stdio::null())
        .spawn()
        .map_err(|_| "start")?;
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return read_summary(out),
            Ok(Some(status)) => return Err(reader_error(status.code()).into()),
            Ok(None) if start.elapsed() < Duration::from_secs(180) => {
                std::thread::sleep(Duration::from_millis(200))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("timeout".into());
            }
        }
    }
}

/// A shorter or different recording of the same match must not touch the saved one.
fn same_recording(a: &Summary, b: &Summary) -> bool {
    (a.id, a.build, a.ticks, a.hz, &a.heroes) == (b.id, b.build, b.ticks, b.hz, &b.heroes)
}

// The process lock alone cannot protect a swap from a second desktop instance.
fn library_lock(root: &Path) -> Result<File> {
    let path = root.join(".library.lock");
    if fs::symlink_metadata(&path).is_ok_and(|m| !m.is_file()) {
        return Err("link".into());
    }
    let file = File::options().create(true).truncate(false).write(true).open(path)
        .map_err(|_| IO_ERROR)?;
    file.try_lock().map_err(|_| BUSY)?;
    Ok(file)
}

// A crash between the two renames leaves the old copy here. After the second
// rename the new directory is complete and the backup can be retired.
fn recover(root: &Path) -> Result<()> {
    for entry in fs::read_dir(root).map_err(|_| IO_ERROR)? {
        let entry = entry.map_err(|_| IO_ERROR)?;
        let name = entry.file_name();
        let Some(suffix) = name.to_str().and_then(|n| n.strip_prefix(BACKUP)) else { continue };
        let Some(id) = folder_id(suffix.as_ref()) else { continue };
        if !entry.file_type().map_err(|_| IO_ERROR)?.is_dir() {
            continue;
        }
        let backup = entry.path();
        let saved = root.join(suffix);
        match fs::symlink_metadata(&saved) {
            Err(e) if e.kind() == ErrorKind::NotFound => {
                if read_summary(&backup).is_ok_and(|s| s.id == id) {
                    fs::rename(backup, saved).map_err(|_| "locked")?;
                }
            }
            Ok(_) => {
                if let (Ok(current), Ok(old)) = (read_match(root, id), read_summary(&backup)) {
                    if same_recording(&current, &old) {
                        retire(&backup);
                    }
                }
            }
            Err(_) => return Err(IO_ERROR.into()),
        }
    }
    Ok(())
}

fn retire(backup: &Path) {
    // Once marked as trash, a failed cleanup must never resurrect a deleted match.
    let trash = backup.with_file_name(format!("{TRASH}{}", backup.file_name().unwrap().to_string_lossy()));
    if fs::rename(backup, &trash).is_ok() {
        let _ = fs::remove_dir_all(trash);
    }
}

fn refresh(new: &Path, saved: &Path) -> Result<()> {
    let old = read_summary(saved)?;
    if !same_recording(&old, &read_summary(new)?) {
        return Err("different".into());
    }
    // Preserve optional streams from earlier readers and the first import date.
    // Finish all fallible writes before touching the visible directory.
    for entry in fs::read_dir(saved).map_err(|_| IO_ERROR)? {
        let entry = entry.map_err(|_| IO_ERROR)?;
        let name = entry.file_name();
        let dest = new.join(&name);
        if name == IMPORTED {
            if let Some(at) = read_imported(saved) {
                let bytes = serde_json::to_vec(&Imported { at }).map_err(|_| IO_ERROR)?;
                fs::write(dest, bytes).map_err(|_| IO_ERROR)?;
            }
        } else if !dest.try_exists().map_err(|_| IO_ERROR)? {
            if !entry.file_type().map_err(|_| IO_ERROR)?.is_file() {
                return Err("link".into());
            }
            fs::copy(entry.path(), dest).map_err(|_| IO_ERROR)?;
        }
    }
    let backup = saved.with_file_name(format!("{BACKUP}{}", old.id));
    if !matches!(fs::symlink_metadata(&backup), Err(e) if e.kind() == ErrorKind::NotFound) {
        return Err("locked".into());
    }
    fs::rename(saved, &backup).map_err(|_| "locked")?;
    if fs::rename(new, saved).is_err() {
        fs::rename(&backup, saved).map_err(|_| "locked")?;
        return Err(IO_ERROR.into());
    }
    retire(&backup);
    Ok(())
}

fn import(root: &Path, source: &Path, account: u32) -> Result<Summary> {
    let _guard = IMPORT.try_write().map_err(|_| BUSY)?;
    import_with(root, |tmp| convert(source, tmp, account))
}

fn import_with(root: &Path, reader: impl FnOnce(&Path) -> Result<Summary>) -> Result<Summary> {
    fs::create_dir_all(root).map_err(|_| IO_ERROR)?;
    let _lock = library_lock(root)?;
    recover(root)?;
    sweep(root);
    // A reader process can outlive its parent. Never reuse its output directory.
    let nonce = SystemTime::now().duration_since(UNIX_EPOCH).map_err(|_| "clock")?.as_nanos();
    let tmp = root.join(format!("{PARTIAL}{}-{nonce}", std::process::id()));
    fs::create_dir(&tmp).map_err(|_| IO_ERROR)?;
    let result = reader(&tmp).and_then(|s| {
        for (file, limit) in STREAMS {
            match fs::symlink_metadata(tmp.join(file)) {
                Ok(m) if m.is_file() && m.len() <= limit => {}
                Err(e) if file != "frames.jsonl" && e.kind() == ErrorKind::NotFound => {}
                _ => return Err(INVALID.into()),
            }
        }
        write_imported(&tmp)?;
        let dest = root.join(s.id.to_string());
        if fs::symlink_metadata(&dest).is_ok() {
            let dest = managed_dir(root, s.id)?;
            read_match(root, s.id).map_err(|_| DAMAGED)?;
            refresh(&tmp, &dest)?;
            return Ok(s);
        }
        fs::rename(&tmp, dest).map_err(|_| IO_ERROR)?;
        Ok(s)
    });
    let _ = fs::remove_dir_all(tmp);
    result
}

pub struct Library(PathBuf, Mutex<Option<PathBuf>>);

pub fn library(app: &tauri::App) -> tauri::Result<Library> {
    Ok(Library(
        app.path().app_local_data_dir()?.join("replay-lab-v1"),
        Mutex::new(None),
    ))
}

fn check_account(account: u32) -> Result<()> {
    if account == active_account().unwrap_or(0) {
        Ok(())
    } else {
        Err("accountChanged".into())
    }
}

fn profile(base: &Path, account: u32) -> Result<PathBuf> {
    let name = if account == 0 { "local".into() } else { format!("steam-{account}") };
    let root = base.join(name);
    for dir in [base, root.as_path()] {
        match fs::symlink_metadata(dir) {
            Ok(meta) if meta.is_dir() => {}
            Ok(_) => return Err("link".into()),
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Err(_) => return Err(IO_ERROR.into()),
        }
    }
    Ok(root)
}

// Only the reader's unique local match can identify the original importer.
// Names, current login alone and match IDs are insufficient.
fn legacy_owner(dir: &Path) -> Option<u32> {
    use std::io::{BufRead, BufReader};
    let file = open_regular(&dir.join("world-v1.jsonl")).ok()?;
    if file.metadata().ok()?.len() > 128 << 20 {
        return None;
    }
    let mut owner = None;
    for line in BufReader::new(file).lines() {
        let line = line.ok()?;
        if line.starts_with("[\"localPlayer\"") {
            let (_, tick, slot, account): (String, u32, u32, u32) = serde_json::from_str(&line).ok()?;
            if owner.is_some() || tick != 0 || !(1..=12).contains(&slot) || account == 0 {
                return None;
            }
            owner = Some(account);
        }
    }
    owner
}

fn legacy_matches(base: &Path) -> Result<Vec<u64>> {
    let entries = match fs::read_dir(base) {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(vec![]),
        other => other.map_err(|_| IO_ERROR)?,
    };
    let mut ids = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|_| IO_ERROR)?;
        if let Some(id) = folder_id(&entry.file_name()) {
            if entry.file_type().map_err(|_| IO_ERROR)?.is_dir() {
                ids.push(id);
            }
        }
    }
    Ok(ids)
}

fn migrate(base: &Path, account: u32) -> Result<usize> {
    if account == 0 {
        return Ok(0);
    }
    let mut recovered = 0;
    let root = profile(base, account)?;
    for id in legacy_matches(base)? {
        let dest = root.join(id.to_string());
        if !matches!(fs::symlink_metadata(&dest), Err(e) if e.kind() == ErrorKind::NotFound) {
            continue;
        }
        let dir = managed_dir(base, id)?;
        if read_match(base, id).is_ok() && legacy_owner(&dir) == Some(account) {
            fs::create_dir_all(&root).map_err(|_| IO_ERROR)?;
            fs::rename(dir, dest).map_err(|_| IO_ERROR)?;
            recovered += 1;
        }
    }
    Ok(recovered)
}

#[tauri::command]
pub async fn replay_library(
    state: tauri::State<'_, Library>,
    probe: Option<bool>,
    restore: Option<u32>,
) -> Result<Listing> {
    let account = active_account().unwrap_or(0);
    if probe == Some(true) {
        return Ok(Listing { account, ..Listing::default() });
    }
    let base = state.0.clone();
    let root = profile(&base, account)?;
    let pending = state.1.lock().unwrap().is_some();
    tauri::async_runtime::spawn_blocking(move || {
        let recovered = if let Some(expected) = restore {
            let _guard = IMPORT.try_write().map_err(|_| BUSY)?;
            check_account(expected)?;
            if expected != account {
                return Err("accountChanged".into());
            }
            fs::create_dir_all(&root).map_err(|_| IO_ERROR)?;
            let _lock = library_lock(&root)?;
            recover(&root)?;
            migrate(&base, account)?
        } else {
            0
        };
        if let Ok(_guard) = IMPORT.try_write() {
            if root.is_dir() {
                let _lock = library_lock(&root)?;
                recover(&root)?;
                sweep(&root);
            }
        }
        let legacy = !legacy_matches(&base)?.is_empty();
        let rows = list(&root)?;
        check_account(account)?;
        Ok(Listing { pending, account, legacy, recovered, ..rows })
    })
    .await
    .map_err(|_| IO_ERROR)?
}

#[tauri::command]
pub async fn replay_delete(
    state: tauri::State<'_, Library>,
    id: u64,
    stamp: String,
    account: u32,
) -> Result<()> {
    check_account(account)?;
    let root = profile(&state.0, account)?;
    tauri::async_runtime::spawn_blocking(move || delete_copy(&root, id, Some(&stamp)))
        .await
        .map_err(|_| IO_ERROR)?
}

#[cfg(not(windows))]
fn pick(_owner: isize) -> Result<Option<PathBuf>> {
    let picker = Command::new("zenity")
        .args(["--file-selection", "--file-filter=Deadlock | *.dem *.DEM"])
        .output()
        .map_err(|_| "zenity")?;
    if picker.status.code() == Some(1) {
        return Ok(None);
    }
    if !picker.status.success() {
        return Err("picker".into());
    }
    Ok(Some(PathBuf::from(
        String::from_utf8(picker.stdout)
            .map_err(|_| INVALID)?
            .trim_end_matches('\n'),
    )))
}

/// System file dialog, modal to the replay window. The owner is a raw HWND.
#[cfg(windows)]
fn pick(owner: isize) -> Result<Option<PathBuf>> {
    use std::os::windows::ffi::OsStringExt;
    use windows_sys::Win32::UI::Controls::Dialogs::{
        CommDlgExtendedError, GetOpenFileNameW, OFN_EXPLORER, OFN_FILEMUSTEXIST, OFN_HIDEREADONLY,
        OFN_NOCHANGEDIR, OFN_PATHMUSTEXIST, OPENFILENAMEW,
    };
    let wide = |s: &str| s.encode_utf16().collect::<Vec<u16>>();
    let filter = wide("Deadlock (*.dem)\0*.dem\0\0");
    let mut file = vec![0u16; 32_768];
    // SAFETY: every field is valid when zeroed, and the buffers outlive the call.
    let mut dialog: OPENFILENAMEW = unsafe { std::mem::zeroed() };
    dialog.lStructSize = std::mem::size_of::<OPENFILENAMEW>() as u32;
    dialog.hwndOwner = owner as _;
    dialog.lpstrFilter = filter.as_ptr();
    dialog.lpstrFile = file.as_mut_ptr();
    dialog.nMaxFile = file.len() as u32;
    dialog.Flags =
        OFN_EXPLORER | OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_HIDEREADONLY | OFN_NOCHANGEDIR;
    if unsafe { GetOpenFileNameW(&mut dialog) } == 0 {
        // Zero means that the user closed the dialog.
        return match unsafe { CommDlgExtendedError() } {
            0 => Ok(None),
            _ => Err("picker".into()),
        };
    }
    let end = file.iter().position(|&c| c == 0).unwrap_or(file.len());
    Ok(Some(PathBuf::from(std::ffi::OsString::from_wide(
        &file[..end],
    ))))
}

#[tauri::command]
pub async fn replay_import(
    account: u32,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Library>,
) -> Result<Option<Summary>> {
    #[cfg(windows)]
    let owner = window.hwnd().map_or(0, |h| h.0 as isize);
    #[cfg(not(windows))]
    let owner = {
        let _ = window;
        0
    };
    check_account(account)?;
    let root = profile(&state.0, account)?;
    let path = state.1.lock().unwrap().take();
    tauri::async_runtime::spawn_blocking(move || {
        let source = match path {
            Some(file) => file,
            None => match pick(owner)? {
                Some(file) => file,
                None => return Ok(None),
            },
        };
        check_account(account)?;
        let result = import(&root, &source, account)?;
        check_account(account)?;
        Ok(Some(result))
    })
    .await
    .map_err(|_| IO_ERROR)?
}

const STREAMS: [(&str, u64); 6] = [
    ("frames.jsonl", 64 << 20),
    ("tactics.jsonl", 4 << 20),
    ("state.jsonl", 64 << 20),
    ("world-v1.jsonl", 128 << 20),
    ("clock-v1.jsonl", 1 << 20),
    ("score-v1.jsonl", 4 << 20),
];

fn load_frames(dir: &Path, id: u64) -> Result<Vec<u8>> {
    let _guard = IMPORT.read().map_err(|_| IO_ERROR)?;
    let path = managed_dir(dir, id)?;
    read_match(dir, id)?;
    let mut bytes = Vec::new();
    for (file, limit) in STREAMS {
        let source = path.join(file);
        if file != "frames.jsonl" && fs::symlink_metadata(&source).is_err() {
            continue;
        }
        let count = open_regular(&source)
            .map_err(|_| INVALID)?
            .take(limit + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| INVALID)?;
        if count as u64 > limit {
            return Err(INVALID.into());
        }
        bytes.push(b'\n');
    }
    Ok(bytes)
}

#[tauri::command]
pub async fn replay_frames(state: tauri::State<'_, Library>, id: u64, account: u32) -> Result<tauri::ipc::Response> {
    check_account(account)?;
    let root = profile(&state.0, account)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut bytes = load_frames(&root, id)?;
        check_account(account)?;
        bytes.extend_from_slice(format!("[\"activeAccount\",0,{account}]\n").as_bytes());
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
    .map_err(|_| IO_ERROR)?
}

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            app.manage(Library(
                app.path().app_local_data_dir()?.join("replay-lab-v1"),
                Mutex::new(std::env::args_os().nth(2).map(PathBuf::from)),
            ));
            WebviewWindowBuilder::new(app, "replays", WebviewUrl::App("_app/index.html".into()))
                .title("Replays · Jukejoint")
                .inner_size(1190., 850.)
                .min_inner_size(830., 650.)
                .background_color(crate::WINDOW_BG)
                .build()?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            replay_library,
            replay_frames,
            replay_import,
            replay_delete
        ])
        .run(tauri::generate_context!())
        .expect("Falha ao abrir o laboratório");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_missing_or_malformed_data() {
        assert!(read_summary(Path::new("does-not-exist")).is_err());
        assert!(convert(Path::new("Cargo.toml"), Path::new("."), 0).is_err());
    }

    struct Temp(PathBuf);

    impl Temp {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("jj-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir(&dir).unwrap();
            Self(dir)
        }

        fn add(&self, folder: &str, id: u64) -> PathBuf {
            let dir = self.0.join(folder);
            fs::create_dir(&dir).unwrap();
            let summary = Summary {
                version: 1,
                id,
                build: 1,
                ticks: 6400,
                hz: 64,
                heroes: (1..=12).map(|n| (n, n)).collect(),
                deaths: vec![],
                death_counts: [0; 13],
                date: None,
            };
            let text = serde_json::to_vec(&summary).unwrap();
            fs::write(dir.join("summary.json"), text).unwrap();
            fs::write(dir.join("frames.jsonl"), "[]\n").unwrap();
            dir
        }

        fn names(&self) -> Vec<String> {
            let mut names: Vec<_> = fs::read_dir(&self.0)
                .unwrap()
                .map(|e| e.unwrap().file_name().into_string().unwrap())
                .collect();
            names.sort();
            names
        }
    }

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[cfg(unix)]
    fn link(target: &Path, at: &Path) {
        std::os::unix::fs::symlink(target, at).unwrap();
    }

    /// A junction needs no special privilege, unlike a symbolic link.
    #[cfg(windows)]
    fn link(target: &Path, at: &Path) {
        let done = Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .args([at, target])
            .stdout(Stdio::null())
            .status()
            .unwrap();
        assert!(done.success());
    }

    #[test]
    fn identical_match_ids_are_independent_across_profiles() {
        let lib = Temp::new("profiles");
        for account in [0, 1, 2] {
            let root = profile(&lib.0, account).unwrap();
            fs::create_dir(&root).unwrap();
            lib.add(&format!("{}/77", root.file_name().unwrap().to_str().unwrap()), 77);
        }
        let first = profile(&lib.0, 1).unwrap();
        remove_match(&first, 77, None).unwrap();
        assert!(list(&first).unwrap().matches.is_empty());
        for account in [0, 2] {
            assert!(read_match(&profile(&lib.0, account).unwrap(), 77).is_ok());
        }
    }

    #[test]
    fn migration_is_scoped_and_preserves_unknown_matches() {
        let lib = Temp::new("migration");
        for (id, owner) in [(11, 1), (12, 2), (13, 0), (14, 1)] {
            let dir = lib.add(&id.to_string(), id);
            let mut row = format!("[\"localPlayer\",0,1,{owner}]\n");
            if id == 14 {
                row.push_str("[\"localPlayer\",0,2,1]\n");
            }
            fs::write(dir.join("world-v1.jsonl"), row).unwrap();
            fs::write(dir.join(IMPORTED), r#"{"importedAt":42}"#).unwrap();
        }
        lib.add("15", 15);
        migrate(&lib.0, 0).unwrap();
        assert_eq!(legacy_matches(&lib.0).unwrap().len(), 5);
        assert_eq!(migrate(&lib.0, 1).unwrap(), 1);
        assert_eq!(migrate(&lib.0, 1).unwrap(), 0);
        let first = profile(&lib.0, 1).unwrap();
        let second = profile(&lib.0, 2).unwrap();
        assert_eq!(list(&first).unwrap().matches[0].imported_at, Some(42));
        assert!(read_match(&second, 11).is_err());
        assert!(list(&profile(&lib.0, 0).unwrap()).unwrap().matches.is_empty());
        assert_eq!(legacy_matches(&lib.0).unwrap().len(), 4);
        fs::create_dir_all(second.join("12")).unwrap();
        migrate(&lib.0, 2).unwrap();
        assert!(read_match(&lib.0, 12).is_ok());
        assert!(read_match(&second, 12).is_err());
        assert!(read_match(&first, 11).is_ok());
    }

    #[test]
    fn lists_matches_with_size_clock_and_import_date() {
        let lib = Temp::new("list");
        assert!(list(&lib.0.join("missing")).unwrap().matches.is_empty());
        lib.add("7", 7);
        let new = lib.add("8", 8);
        write_imported(&new).unwrap();
        fs::write(new.join("clock-v1.jsonl"), "[\"pause\",64,128]\n").unwrap();
        fs::write(lib.0.join("9"), "a file").unwrap();
        fs::create_dir(lib.0.join("007")).unwrap();

        let out = list(&lib.0).unwrap();
        assert!(out.broken.is_empty());
        assert_eq!(out.matches.iter().map(|e| e.summary.id).collect::<Vec<_>>(), [8, 7]);
        let [new, old] = &out.matches[..] else { panic!() };
        assert!(new.imported_at.is_some() && old.imported_at.is_none());
        assert_eq!(new.pauses, Some(vec![(64, 128)]));
        assert_eq!(old.pauses, None);
        assert_eq!(out.bytes, new.bytes + old.bytes + 6);

        let row = serde_json::to_value(old).unwrap();
        assert_eq!(row["match"], 7);
        assert!(row["date"].is_null() && row["importedAt"].is_null());
    }

    #[test]
    fn damaged_clock_or_import_date_does_not_hide_the_match() {
        let lib = Temp::new("extras");
        let dir = lib.add("7", 7);
        fs::write(dir.join(IMPORTED), "{").unwrap();
        fs::write(dir.join("clock-v1.jsonl"), "[\"pause\",128,64]").unwrap();
        let out = list(&lib.0).unwrap();
        assert_eq!(out.matches[0].imported_at, None);
        assert_eq!(out.matches[0].pauses, None);
    }

    #[test]
    fn broken_folders_are_reported_next_to_valid_ones() {
        let lib = Temp::new("broken");
        lib.add("7", 7);
        fs::write(lib.add("8", 8).join("summary.json"), "{").unwrap();
        lib.add("9", 7);
        fs::create_dir(lib.0.join("10")).unwrap();
        let out = list(&lib.0).unwrap();
        assert_eq!(out.matches.len(), 1);
        assert_eq!(out.broken.iter().map(|b| b.id).collect::<Vec<_>>(), [10, 9, 8]);
        assert!(out.broken[2].bytes > 0);

        remove_match(&lib.0, 8, None).unwrap();
        assert_eq!(lib.names(), ["10", "7", "9"]);
    }

    #[test]
    fn deletes_only_the_requested_match() {
        let lib = Temp::new("delete");
        lib.add("7", 7);
        lib.add("70", 70);
        let before = list(&lib.0).unwrap().bytes;
        fs::create_dir(lib.0.join(".delete-7")).unwrap();
        fs::write(lib.0.join(".delete-7/left"), "over").unwrap();
        remove_match(&lib.0, 7, None).unwrap();
        assert_eq!(lib.names(), ["70"]);
        let after = list(&lib.0).unwrap();
        assert_eq!(after.matches[0].summary.id, 70);
        assert_eq!(after.bytes, after.matches[0].bytes);
        assert!(after.bytes < before);
        assert_eq!(remove_match(&lib.0, 7, None).unwrap_err(), NOT_FOUND);
    }

    #[cfg(windows)]
    #[test]
    fn a_file_in_use_leaves_the_match_whole() {
        use std::os::windows::fs::OpenOptionsExt;
        let lib = Temp::new("in-use");
        let frames = lib.add("7", 7).join("frames.jsonl");
        let open = fs::OpenOptions::new().read(true).share_mode(0).open(frames).unwrap();
        assert!(remove_match(&lib.0, 7, None).is_err());
        assert_eq!(lib.names(), ["7"]);
        drop(open);
        assert!(read_match(&lib.0, 7).is_ok());
        remove_match(&lib.0, 7, None).unwrap();
    }

    #[test]
    fn rejects_invalid_ids() {
        let lib = Temp::new("ids");
        lib.add("7", 7);
        for id in [0, MAX_ID + 1, u64::MAX] {
            assert_eq!(delete(&lib.0, id).unwrap_err(), "badId");
        }
        for name in ["", ".", "..", "0", "+7", "007", "7 ", "7/..", "-7", "9007199254740992"] {
            assert_eq!(folder_id(name.as_ref()), None, "{name}");
        }
        assert_eq!(folder_id("7".as_ref()), Some(7));
        assert_eq!(lib.names(), ["7"]);
    }

    #[test]
    fn deletion_waits_for_the_import() {
        let lib = Temp::new("lock");
        lib.add("7", 7);
        let guard = IMPORT.write().unwrap();
        assert_eq!(delete(&lib.0, 7).unwrap_err(), BUSY);
        assert_eq!(lib.names(), ["7"]);
        drop(guard);
    }

    #[test]
    fn abandoned_imports_are_removed_but_not_the_ones_under_way() {
        let lib = Temp::new("partial");
        lib.add("7", 7);
        lib.add(".import-1", 8);
        sweep_at(&lib.0, SystemTime::now() + ABANDONED / 2);
        assert_eq!(lib.names(), [".import-1", "7"]);
        sweep_at(&lib.0, SystemTime::now() + ABANDONED * 2);
        assert_eq!(lib.names(), ["7"]);
    }

    #[test]
    fn failed_reader_never_publishes_partial_output() {
        let lib = Temp::new("reader-write");
        let saved = lib.add("7", 7);
        let result = import_with(&lib.0, |tmp| {
            fs::write(tmp.join("frames.jsonl"), "partial").unwrap();
            Err(reader_error(Some(13)).into())
        });
        assert_eq!(result.err().as_deref(), Some("write"));
        assert_eq!(lib.names(), [".library.lock", "7"]);
        assert_eq!(fs::read_to_string(saved.join("frames.jsonl")).unwrap(), "[]\n");
    }

    #[test]
    fn interrupted_replacement_restores_or_keeps_one_complete_copy() {
        let lib = Temp::new("swap");
        let old = lib.add(".previous-7", 7);
        fs::write(old.join("frames.jsonl"), "before").unwrap();
        let new = lib.add(".import-42", 7);
        fs::write(new.join("frames.jsonl"), "after").unwrap();
        recover(&lib.0).unwrap();
        let saved = lib.0.join("7");
        assert_eq!(fs::read_to_string(saved.join("frames.jsonl")).unwrap(), "before");
        fs::rename(&saved, &old).unwrap();
        fs::rename(new, &saved).unwrap();
        recover(&lib.0).unwrap();
        recover(&lib.0).unwrap();
        assert_eq!(lib.names(), ["7"]);
        assert_eq!(fs::read_to_string(saved.join("frames.jsonl")).unwrap(), "after");
    }

    #[test]
    fn staging_failure_and_conflicts_leave_the_original_untouched() {
        let lib = Temp::new("conflict");
        let saved = lib.add("7", 7);
        let new = lib.add("new", 7);
        let other = lib.add("other", 8);
        fs::write(saved.join("frames.jsonl"), "original").unwrap();
        assert_eq!(refresh(&other, &saved).unwrap_err(), "different");
        write_imported(&saved).unwrap();
        fs::create_dir(new.join(IMPORTED)).unwrap();
        assert_eq!(refresh(&new, &saved).unwrap_err(), IO_ERROR);
        assert_eq!(fs::read_to_string(saved.join("frames.jsonl")).unwrap(), "original");
        assert!(!lib.0.join(".previous-7").exists());
    }

    #[test]
    fn competing_writers_cannot_replace_the_same_copy() {
        let lib = Temp::new("writers");
        let lock = library_lock(&lib.0).unwrap();
        assert_eq!(library_lock(&lib.0).unwrap_err(), BUSY);
        drop(lock);
        assert!(library_lock(&lib.0).is_ok());
    }

    #[test]
    fn importing_again_repairs_files_and_keeps_the_first_date() {
        let lib = Temp::new("repair");
        let saved = lib.add("7", 7);
        let new = lib.add("new", 7);
        fs::write(saved.join(IMPORTED), r#"{"importedAt":5}"#).unwrap();
        fs::write(saved.join("frames.jsonl"), "damaged").unwrap();
        fs::write(saved.join("score-v1.jsonl"), "damaged").unwrap();
        fs::write(saved.join("world-v1.jsonl"), "kept").unwrap();
        fs::write(new.join("score-v1.jsonl"), "good").unwrap();
        write_imported(&new).unwrap();
        refresh(&new, &saved).unwrap();
        let text = |file| fs::read_to_string(saved.join(file)).unwrap();
        assert_eq!(text("frames.jsonl"), "[]\n");
        assert_eq!(text("score-v1.jsonl"), "good");
        assert_eq!(text("world-v1.jsonl"), "kept");
        assert_eq!(read_imported(&saved), Some(5));
    }

    #[test]
    fn a_shorter_recording_is_not_the_same_one() {
        let lib = Temp::new("same");
        let dir = lib.add("7", 7);
        let read = || read_summary(&dir).unwrap();
        // A newer reader may correct what it derives from the same recording.
        assert!(same_recording(&read(), &Summary { date: Some(1), ..read() }));
        assert!(!same_recording(&read(), &Summary { ticks: 6000, ..read() }));
    }

    #[test]
    fn never_follows_links_out_of_the_library() {
        let lib = Temp::new("links");
        let outside = Temp::new("outside");
        let kept = outside.add("7", 7);
        link(&kept, &lib.0.join("7"));
        link(&kept, &lib.add("8", 8).join("inner"));

        let out = list(&lib.0).unwrap();
        assert_eq!(out.broken.iter().map(|b| b.id).collect::<Vec<_>>(), [7]);
        assert_eq!(out.bytes, out.matches[0].bytes);
        assert!(remove_match(&lib.0, 7, None).is_err());
        remove_match(&lib.0, 8, None).unwrap();
        assert_eq!(lib.names(), ["7"]);
        assert!(read_match(&outside.0, 7).is_ok());
    }

    #[test]
    fn reader_errors_have_their_own_message() {
        let known = [10, 11, 12, 13].map(|c| reader_error(Some(c)));
        assert!(known.iter().all(|m| *m != INVALID));
        assert_eq!(known.iter().collect::<std::collections::HashSet<_>>().len(), 4);
        for code in [None, Some(1), Some(14)] {
            assert_eq!(reader_error(code), INVALID);
        }
    }

    #[test]
    #[ignore = "requires JJ_READER and JJ_TEST_DEMO pointing to a normal local replay"]
    fn import_twice_and_reopen() {
        let dir = std::env::temp_dir().join(format!("jj-test-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let demo = PathBuf::from(std::env::var_os("JJ_TEST_DEMO").unwrap());
        let first = import(&dir, &demo, 0).unwrap();
        let saved = dir.join(first.id.to_string());
        for file in [
            "tactics.jsonl",
            "state.jsonl",
            "world-v1.jsonl",
            "clock-v1.jsonl",
            "score-v1.jsonl",
        ] {
            fs::remove_file(saved.join(file)).unwrap();
        }
        let first_date = read_imported(&saved).unwrap();
        let legacy = load_frames(&dir, first.id).unwrap();
        fs::write(saved.join("state.jsonl"), "old reader").unwrap();
        let second = import(&dir, &demo, 0).unwrap();
        assert!(saved.join("clock-v1.jsonl").is_file());
        assert_ne!(fs::read(saved.join("state.jsonl")).unwrap(), b"old reader");
        let upgraded = load_frames(&dir, first.id).unwrap();
        assert!(upgraded.starts_with(&legacy) && upgraded.len() > legacy.len());
        let lines = std::str::from_utf8(&upgraded).unwrap();
        assert!(lines.contains("[\"world\",") && lines.contains("[\"building\","));
        assert!(lines.contains("[\"kill\",") && lines.contains("[\"score\","));
        assert!(lines.contains("[\"vital\",") && lines.contains("[\"life\","));
        assert!(load_frames(&dir, first.id + 1).is_err());
        assert_eq!(first.id, second.id);
        assert_eq!(read_imported(&saved), Some(first_date));
        assert_eq!(legacy_matches(&dir).unwrap().len(), 1);
        let stored = read_summary(&dir.join(first.id.to_string())).unwrap();
        assert_eq!(stored.deaths, first.deaths);
        assert_eq!(stored.heroes, first.heroes);
        assert!(demo.exists());
        let listed = list(&dir).unwrap();
        assert!(listed.matches[0].imported_at.is_some() && listed.matches[0].pauses.is_some());
        if let Some(path) = std::env::var_os("JJ_TEST_BAD_DEMO") {
            assert!(import(&dir, Path::new(&path), 0).is_err());
            assert_eq!(legacy_matches(&dir).unwrap().len(), 1);
        }
        let size = demo.metadata().unwrap().len();
        delete(&dir, first.id).unwrap();
        assert_eq!(legacy_matches(&dir).unwrap().len(), 0);
        assert_eq!(demo.metadata().unwrap().len(), size);
        fs::remove_dir_all(dir).unwrap();
    }
}
