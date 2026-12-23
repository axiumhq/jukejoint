//! Standalone development window for Linux and Windows debug builds. No engine, network or Steam login.
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

type Result<T> = std::result::Result<T, String>;
const IO_ERROR: &str = "Verifique o espaço e as permissões da biblioteca.";
const INVALID: &str = "Replay incompleto ou incompatível. Use uma partida normal de 12 jogadores.";
static IMPORT: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize)]
struct Summary {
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

fn read_summary(dir: &Path) -> Result<Summary> {
    let file = File::open(dir.join("summary.json")).map_err(|_| INVALID)?;
    let s: Summary = serde_json::from_reader(file.take(1024 * 1024)).map_err(|_| INVALID)?;
    if s.version != 1
        || s.id == 0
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
    let root =
        PathBuf::from(std::env::var_os("JJ_READER").ok_or("Configure JJ_READER para importar.")?);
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
        .arg(source)
        .arg(out)
        .stdin(Stdio::null())
        .spawn()
        .map_err(|_| "Não foi possível iniciar o leitor local.")?;
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return read_summary(out),
            Ok(Some(_)) => return Err(INVALID.into()),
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

fn import(root: &Path, source: &Path) -> Result<Summary> {
    let _guard = IMPORT
        .try_lock()
        .map_err(|_| "Há outra importação em andamento.")?;
    fs::create_dir_all(root).map_err(|_| IO_ERROR)?;
    let tmp = root.join(format!(".import-{}", std::process::id()));
    fs::create_dir(&tmp).map_err(|_| IO_ERROR)?;
    let result = convert(source, &tmp).and_then(|s| {
        let dest = root.join(s.id.to_string());
        if dest.exists() {
            let saved = read_summary(&dest)?;
            // Only enrich a byte-compatible summary. Never replace the source replay.
            if fs::read(tmp.join("summary.json")).map_err(|_| IO_ERROR)?
                == fs::read(dest.join("summary.json")).map_err(|_| IO_ERROR)?
            {
                // Readers without the pause clock also wrote wrong ultimate cooldowns.
                let stale = tmp.join("clock-v1.jsonl").is_file()
                    && !dest.join("clock-v1.jsonl").exists();
                for file in ["tactics.jsonl", "state.jsonl", "world-v1.jsonl", "clock-v1.jsonl"] {
                    let extra = tmp.join(file);
                    let refresh = stale && file == "state.jsonl";
                    if extra.is_file() && (refresh || !dest.join(file).exists()) {
                        fs::rename(extra, dest.join(file)).map_err(|_| IO_ERROR)?;
                    }
                }
            }
            return Ok(saved);
        }
        fs::rename(&tmp, dest).map_err(|_| IO_ERROR)?;
        Ok(s)
    });
    let _ = fs::remove_dir_all(tmp);
    result
}

struct Library(PathBuf, Mutex<Option<PathBuf>>);

#[tauri::command]
fn replay_library(state: tauri::State<Library>) -> Result<(Vec<Summary>, bool)> {
    let mut items = vec![];
    if state.0.exists() {
        for entry in fs::read_dir(&state.0).map_err(|_| IO_ERROR)? {
            let path = entry.map_err(|_| IO_ERROR)?.path();
            if path
                .file_name()
                .and_then(|s| s.to_str())
                .is_some_and(|s| s.parse::<u64>().is_ok())
            {
                items.push(read_summary(&path)?);
            }
        }
    }
    items.sort_by_key(|s| std::cmp::Reverse(s.id));
    Ok((items, state.1.lock().unwrap().is_some()))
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
async fn replay_import(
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
    let path = dir.join(id.to_string());
    if read_summary(&path)?.id != id {
        return Err(INVALID.into());
    }
    let mut bytes = Vec::new();
    for (file, limit) in [
        ("frames.jsonl", 64 << 20),
        ("tactics.jsonl", 4 << 20),
        ("state.jsonl", 64 << 20),
        ("world-v1.jsonl", 128 << 20),
        ("clock-v1.jsonl", 1 << 20),
    ] {
        let source = path.join(file);
        if file != "frames.jsonl" && !source.exists() {
            continue;
        }
        let count = File::open(source)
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
async fn replay_frames(state: tauri::State<'_, Library>, id: u64) -> Result<tauri::ipc::Response> {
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
            replay_import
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

    #[test]
    #[ignore = "requires JJ_READER and JJ_TEST_DEMO pointing to a normal local replay"]
    fn import_twice_and_reopen() {
        let dir = std::env::temp_dir().join(format!("jj-test-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let demo = PathBuf::from(std::env::var_os("JJ_TEST_DEMO").unwrap());
        let first = import(&dir, &demo).unwrap();
        let saved = dir.join(first.id.to_string());
        for file in ["tactics.jsonl", "state.jsonl", "world-v1.jsonl", "clock-v1.jsonl"] {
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
        assert!(lines.contains("[\"vital\",") && lines.contains("[\"life\","));
        assert!(load_frames(&dir, first.id + 1).is_err());
        assert_eq!(first.id, second.id);
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        let stored = read_summary(&dir.join(first.id.to_string())).unwrap();
        assert_eq!(stored.deaths, first.deaths);
        assert_eq!(stored.heroes, first.heroes);
        assert!(demo.exists());
        if let Some(path) = std::env::var_os("JJ_TEST_BAD_DEMO") {
            assert!(import(&dir, Path::new(&path)).is_err());
            assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        }
        fs::remove_dir_all(dir).unwrap();
    }
}
