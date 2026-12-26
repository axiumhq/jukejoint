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
const IO_ERROR: &str = "Verifique o espaço e as permissões da biblioteca.";
const INVALID: &str = "Replay incompleto ou incompatível. Use uma partida normal de 12 jogadores.";
const DAMAGED: &str =
    "A cópia desta partida na biblioteca está danificada. Exclua a cópia e importe de novo.";
const BUSY: &str = "Há outra operação em andamento na biblioteca. Aguarde e tente de novo.";
const NOT_FOUND: &str = "Esta partida não está mais na biblioteca.";
const IMPORTED: &str = "import-v1.json";
const TRASH: &str = ".delete-";
/// Unfinished import. It never becomes part of the library.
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
        return Err("Número de partida inválido.".into());
    }
    let dir = root.join(id.to_string());
    let meta = fs::symlink_metadata(&dir).map_err(|e| match e.kind() {
        ErrorKind::NotFound => NOT_FOUND,
        _ => IO_ERROR,
    })?;
    if !meta.is_dir() {
        return Err("Esta partida é um atalho para outra pasta. Remova o atalho manualmente.".into());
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
        || !dir
            .join("frames.jsonl")
            .metadata()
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
        .map_err(|_| "Confira a data e a hora do computador.")?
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
        return Err("Número de partida inválido.".into());
    }
    let _guard = IMPORT.try_write().map_err(|_| BUSY)?;
    remove_match(root, id, expected)
}

fn remove_match(root: &Path, id: u64, expected: Option<&str>) -> Result<()> {
    let dir = managed_dir(root, id)?;
    if let Some(expected) = expected {
        let bytes = folder_size(&dir);
        if copy_stamp(&dir, bytes) != expected {
            return Err(
                "Esta partida foi alterada em outra janela. A lista foi atualizada; tente de novo."
                    .into(),
            );
        }
    }
    sweep(root);
    // Renaming first removes the whole match from the library or nothing at all.
    let trash = root.join(format!("{TRASH}{id}"));
    fs::rename(&dir, &trash)
        .map_err(|_| "Nada foi excluído. Feche programas que usem a pasta e tente de novo.")?;
    fs::remove_dir_all(&trash).map_err(|_| {
        "A partida saiu da biblioteca, mas restaram arquivos no disco. \
         A limpeza continua na próxima abertura."
            .into()
    })
}

fn reader_error(code: Option<i32>) -> &'static str {
    match code {
        Some(10) => {
            "O arquivo não é um replay válido ou está incompleto. \
             Baixe o replay de novo no jogo e importe o novo arquivo."
        }
        Some(11) => {
            "O leitor não conseguiu interpretar este replay. A versão do jogo pode não ser aceita \
             ou o arquivo pode estar danificado. Baixe o replay de novo ou atualize o leitor."
        }
        Some(12) => {
            "Este replay não é de uma partida normal de 12 jogadores. Escolha outro arquivo."
        }
        Some(13) => {
            "Falha ao ler o replay ou gravar na biblioteca. \
             Libere espaço, confira as permissões e tente de novo."
        }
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
    Err("Leitor de replays não encontrado. Coloque a pasta reader ao lado do app ou configure JJ_READER.".into())
}

fn convert(source: &Path, out: &Path) -> Result<Summary> {
    let mut input = File::open(source).map_err(|_| "Não foi possível abrir o arquivo.")?;
    let meta = input.metadata().map_err(|_| IO_ERROR)?;
    let mut magic = [0; 8];
    if !meta.is_file()
        || meta.len() > 1_500_000_000
        || input.read_exact(&mut magic).is_err()
        || magic != *b"PBDEMS2\0"
    {
        return Err("Selecione um .dem Source 2 descompactado de até 1,5 GB.".into());
    }
    let root = find_reader()?;
    let mut java = Command::new(root.join("runtime/bin/java"));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        java.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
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
        .map_err(|_| "Não foi possível iniciar o leitor local.")?;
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
                return Err(
                    "O leitor excedeu o tempo de processamento ou foi interrompido.".into(),
                );
            }
        }
    }
}

/// A shorter or different recording of the same match must not touch the saved one.
fn same_recording(a: &Summary, b: &Summary) -> bool {
    (a.id, a.build, a.ticks, a.hz, &a.heroes) == (b.id, b.build, b.ticks, b.hz, &b.heroes)
}

/// Replace what the reader wrote again, which also repairs damaged files. Files that this reader
/// did not write and the first import date stay as they are.
fn refresh(new: &Path, saved: &Path) -> Result<()> {
    for file in [
        "summary.json",
        "frames.jsonl",
        "tactics.jsonl",
        "state.jsonl",
        "world-v1.jsonl",
        "clock-v1.jsonl",
        "score-v1.jsonl",
    ] {
        let extra = new.join(file);
        if extra.is_file() {
            fs::rename(extra, saved.join(file)).map_err(|_| IO_ERROR)?;
        }
    }
    if read_imported(saved).is_none() {
        fs::rename(new.join(IMPORTED), saved.join(IMPORTED)).map_err(|_| IO_ERROR)?;
    }
    Ok(())
}

fn import(root: &Path, source: &Path) -> Result<Summary> {
    let _guard = IMPORT.try_write().map_err(|_| BUSY)?;
    fs::create_dir_all(root).map_err(|_| IO_ERROR)?;
    let tmp = root.join(format!("{PARTIAL}{}", std::process::id()));
    // With the lock held, a folder with this process number was left by a program that closed.
    let _ = fs::remove_dir_all(&tmp);
    fs::create_dir(&tmp).map_err(|_| IO_ERROR)?;
    let result = convert(source, &tmp).and_then(|s| {
        write_imported(&tmp)?;
        let dest = root.join(s.id.to_string());
        if fs::symlink_metadata(&dest).is_ok() {
            let dest = managed_dir(root, s.id)?;
            let saved = read_match(root, s.id).map_err(|_| DAMAGED)?;
            let new = read_summary(&tmp)?;
            if same_recording(&saved, &new) {
                refresh(&tmp, &dest)?;
                return Ok(new);
            }
            return Ok(saved);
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

#[tauri::command]
pub async fn replay_library(state: tauri::State<'_, Library>) -> Result<Listing> {
    let root = state.0.clone();
    let pending = state.1.lock().unwrap().is_some();
    tauri::async_runtime::spawn_blocking(move || {
        if let Ok(_guard) = IMPORT.try_write() {
            sweep(&root);
        }
        list(&root).map(|l| Listing { pending, ..l })
    })
    .await
    .map_err(|_| IO_ERROR)?
}

#[tauri::command]
pub async fn replay_delete(
    state: tauri::State<'_, Library>,
    id: u64,
    stamp: String,
) -> Result<()> {
    let root = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || delete_copy(&root, id, Some(&stamp)))
        .await
        .map_err(|_| IO_ERROR)?
}

#[cfg(not(windows))]
fn pick(_owner: isize) -> Result<Option<PathBuf>> {
    let picker = Command::new("zenity")
        .args([
            "--file-selection",
            "--title=Importar replay",
            "--file-filter=Deadlock | *.dem *.DEM",
        ])
        .output()
        .map_err(|_| "Instale o Zenity para selecionar um arquivo.")?;
    if picker.status.code() == Some(1) {
        return Ok(None);
    }
    if !picker.status.success() {
        return Err("Falha ao abrir o seletor.".into());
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
    let title = wide("Importar replay\0");
    let filter = wide("Replay do Deadlock (*.dem)\0*.dem\0\0");
    let mut file = vec![0u16; 32_768];
    // SAFETY: every field is valid when zeroed, and the buffers outlive the call.
    let mut dialog: OPENFILENAMEW = unsafe { std::mem::zeroed() };
    dialog.lStructSize = std::mem::size_of::<OPENFILENAMEW>() as u32;
    dialog.hwndOwner = owner as _;
    dialog.lpstrFilter = filter.as_ptr();
    dialog.lpstrFile = file.as_mut_ptr();
    dialog.nMaxFile = file.len() as u32;
    dialog.lpstrTitle = title.as_ptr();
    dialog.Flags =
        OFN_EXPLORER | OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_HIDEREADONLY | OFN_NOCHANGEDIR;
    if unsafe { GetOpenFileNameW(&mut dialog) } == 0 {
        // Zero means that the user closed the dialog.
        return match unsafe { CommDlgExtendedError() } {
            0 => Ok(None),
            _ => Err("Falha ao abrir o seletor.".into()),
        };
    }
    let end = file.iter().position(|&c| c == 0).unwrap_or(file.len());
    Ok(Some(PathBuf::from(std::ffi::OsString::from_wide(
        &file[..end],
    ))))
}

#[tauri::command]
pub async fn replay_import(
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
    let root = state.0.clone();
    let path = state.1.lock().unwrap().take();
    tauri::async_runtime::spawn_blocking(move || {
        let source = match path {
            Some(file) => file,
            None => match pick(owner)? {
                Some(file) => file,
                None => return Ok(None),
            },
        };
        import(&root, &source).map(Some)
    })
    .await
    .map_err(|_| IO_ERROR)?
}

fn load_frames(dir: &Path, id: u64) -> Result<Vec<u8>> {
    let _guard = IMPORT.read().map_err(|_| IO_ERROR)?;
    let path = managed_dir(dir, id)?;
    read_match(dir, id)?;
    let mut bytes = Vec::new();
    for (file, limit) in [
        ("frames.jsonl", 64 << 20),
        ("tactics.jsonl", 4 << 20),
        ("state.jsonl", 64 << 20),
        ("world-v1.jsonl", 128 << 20),
        ("clock-v1.jsonl", 1 << 20),
        ("score-v1.jsonl", 4 << 20),
    ] {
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
pub async fn replay_frames(state: tauri::State<'_, Library>, id: u64) -> Result<tauri::ipc::Response> {
    let root = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        load_frames(&root, id).map(tauri::ipc::Response::new)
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
        assert!(convert(Path::new("Cargo.toml"), Path::new(".")).is_err());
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
            assert_eq!(delete(&lib.0, id).unwrap_err(), "Número de partida inválido.");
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
        let first = import(&dir, &demo).unwrap();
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
        let legacy = load_frames(&dir, first.id).unwrap();
        fs::write(saved.join("state.jsonl"), "old reader").unwrap();
        let second = import(&dir, &demo).unwrap();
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
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        let stored = read_summary(&dir.join(first.id.to_string())).unwrap();
        assert_eq!(stored.deaths, first.deaths);
        assert_eq!(stored.heroes, first.heroes);
        assert!(demo.exists());
        let listed = list(&dir).unwrap();
        assert!(listed.matches[0].imported_at.is_some() && listed.matches[0].pauses.is_some());
        if let Some(path) = std::env::var_os("JJ_TEST_BAD_DEMO") {
            assert!(import(&dir, Path::new(&path)).is_err());
            assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        }
        let size = demo.metadata().unwrap().len();
        delete(&dir, first.id).unwrap();
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
        assert_eq!(demo.metadata().unwrap().len(), size);
        fs::remove_dir_all(dir).unwrap();
    }
}
