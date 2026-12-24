//! Plans on disk: .plandl.json files, opened and saved where the person says. The window names a file only after the
//! person chose it, here or in an earlier run, so nothing in the window can reach any other.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use tauri::ipc::Response;
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, FilePath};

const LARGEST: u64 = 5_000_000;
const HOUSES: &str = "plans.json";
const LARGEST_HOUSES: u64 = 100_000_000;
/// Plans shown on the first screen.
const RECENT: usize = 6;

#[derive(Clone, Default, Serialize)]
pub struct FileResult {
    #[serde(skip_serializing_if = "Option::is_none")]
    path: Option<PathBuf>,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    problem: Option<String>,
}

impl FileResult {
    fn wrong(path: &Path, what: &str) -> Self {
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        Self { path: Some(path.into()), problem: Some(format!("{name} {what}")), text: None }
    }
}

/// The plans opened and saved, the latest first; their paths are kept in the app's own folder.
#[derive(Default)]
pub struct Recent(Mutex<Vec<PathBuf>>);

/// A file in the app's own folder.
pub fn own_file(app: &AppHandle, name: &str) -> Option<PathBuf> {
    // A test leaves the person's own files alone.
    if cfg!(feature = "drive") {
        return std::env::var_os("SKYPLANDL_DATA").map(|folder| PathBuf::from(folder).join(name));
    }
    app.path().app_data_dir().ok().map(|folder| folder.join(name))
}

fn list(app: &AppHandle) -> Option<PathBuf> {
    own_file(app, "recent.json")
}

impl Recent {
    pub fn load(app: &AppHandle) -> Self {
        let paths = list(app).and_then(|file| fs::read(file).ok()).and_then(|bytes| serde_json::from_slice(&bytes).ok());
        Self(Mutex::new(paths.unwrap_or_default()))
    }

    fn has(&self, path: &Path) -> bool {
        self.0.lock().unwrap().iter().any(|one| one == path)
    }

    fn put(&self, app: &AppHandle, path: &Path) {
        let mut paths = self.0.lock().unwrap();
        paths.retain(|one| one != path);
        paths.insert(0, path.into());
        paths.truncate(40);
        // Losing the list loses no plan.
        if let Some(file) = list(app) {
            drop(file.parent().map(fs::create_dir_all));
            drop(write_whole(&file, &serde_json::to_string(&*paths).unwrap_or_default()));
        }
    }
}

fn read(path: &Path) -> FileResult {
    match fs::metadata(path) {
        Ok(about) if about.len() > LARGEST => FileResult::wrong(path, "is too large to be a floor plan."),
        _ => match fs::read_to_string(path) {
            Ok(text) => FileResult { path: Some(path.into()), text: Some(text), problem: None },
            Err(_) => FileResult::wrong(path, "cannot be read."),
        },
    }
}

/// Written beside the old file and then put in its place, so a failure never leaves half a plan.
pub fn write_whole(path: &Path, text: &str) -> io::Result<()> {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let beside = path.with_file_name(format!(".{name}.{}.tmp", std::process::id()));
    fs::write(&beside, text).and_then(|()| fs::rename(&beside, path)).inspect_err(|_| drop(fs::remove_file(&beside)))
}

/// A file the person opened from Finder, or chose.
pub fn open(app: &AppHandle, path: &Path) -> FileResult {
    let file = read(path);
    if file.text.is_some() {
        app.state::<Recent>().put(app, path);
    }
    file
}

fn chosen(path: Option<FilePath>) -> Option<PathBuf> {
    path.and_then(|path| path.into_path().ok())
}

#[tauri::command]
pub async fn files_open(app: AppHandle, window: WebviewWindow) -> FileResult {
    let picked = app.dialog().file().set_parent(&window).add_filter("PlanDL plan", &["json"]).blocking_pick_file();
    chosen(picked).map_or_else(FileResult::default, |path| open(&app, &path))
}

#[tauri::command]
pub async fn files_reopen(path: PathBuf, app: AppHandle, recent: State<'_, Recent>) -> Result<FileResult, String> {
    Ok(if recent.has(&path) { open(&app, &path) } else { FileResult::wrong(&path, "was not opened before.") })
}

fn with_ending(path: PathBuf) -> PathBuf {
    if path.extension().is_some_and(|ending| ending == "json") {
        return path;
    }
    let mut name = path.into_os_string();
    name.push(".plandl.json");
    name.into()
}

#[tauri::command]
pub async fn files_save(
    text: String,
    path: Option<PathBuf>,
    name: String,
    app: AppHandle,
    window: WebviewWindow,
    recent: State<'_, Recent>,
) -> Result<FileResult, String> {
    let path = match path.filter(|path| recent.has(path)) {
        Some(path) => Some(path),
        None => {
            let dialog = app.dialog().file().set_parent(&window).add_filter("PlanDL plan", &["json"]);
            chosen(dialog.set_file_name(format!("{name}.plandl.json")).blocking_save_file()).map(with_ending)
        }
    };
    let Some(path) = path else { return Ok(FileResult::default()) };
    if write_whole(&path, &text).is_err() {
        return Ok(FileResult::wrong(&path, "cannot be saved there."));
    }
    recent.put(&app, &path);
    Ok(FileResult { path: Some(path), ..FileResult::default() })
}

/// The file of ready-made houses, if there is one, as its bytes; none is an empty answer. A developer names one in
/// `SKYPLANDL_PLANS`; else it is `plans.json` in the app's own folder; else the one that comes with the app, among its
/// resources, which no version has yet: `bundle.resources` in tauri.conf.json is where it will be added.
#[tauri::command]
pub async fn files_houses(app: AppHandle) -> Result<Response, String> {
    let named = std::env::var_os("SKYPLANDL_PLANS").filter(|path| !path.is_empty()).map(PathBuf::from);
    let own = own_file(&app, HOUSES).filter(|path| path.exists());
    let bundled = app.path().resource_dir().ok().map(|folder| folder.join(HOUSES)).filter(|path| path.exists());
    houses(named.or(own).or(bundled).as_deref()).map(Response::new)
}

fn houses(path: Option<&Path>) -> Result<Vec<u8>, String> {
    let Some(path) = path else { return Ok(Vec::new()) };
    let read = match fs::metadata(path) {
        Ok(about) if about.len() > LARGEST_HOUSES => return Err("The file of house plans is too large, so the app works without it.".into()),
        about => about.and_then(|_| fs::read(path)),
    };
    read.map_err(|_| "The file of house plans cannot be read, so the app works without it.".into())
}

/// The latest plans that are still there, with their text, for the pictures on the first screen.
#[tauri::command]
pub async fn files_recent(recent: State<'_, Recent>) -> Result<Vec<FileResult>, String> {
    let paths = recent.0.lock().unwrap().clone();
    Ok(paths.iter().map(|path| read(path)).filter(|file| file.text.is_some()).take(RECENT).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_whole_files_and_leaves_nothing_beside_them() {
        let folder = std::env::temp_dir().join(format!("skyplandl-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&folder).unwrap();
        let path = folder.join("House.plandl.json");
        write_whole(&path, "{}").unwrap();
        write_whole(&path, "{\"version\":\"1.0\"}").unwrap();
        assert_eq!(read(&path).text.as_deref(), Some("{\"version\":\"1.0\"}"));
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 1);
        assert!(write_whole(&folder.join("none/House.json"), "{}").is_err());
        assert!(read(&folder.join("gone.json")).problem.unwrap().contains("gone.json cannot be read"));
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_file_of_houses_may_be_missing_and_must_be_readable() {
        assert_eq!(houses(None), Ok(Vec::new()));
        let folder = std::env::temp_dir().join(format!("skyplandl-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&folder).unwrap();
        let path = folder.join(HOUSES);
        assert!(houses(Some(&path)).unwrap_err().contains("cannot be read"));
        fs::write(&path, "{}").unwrap();
        assert_eq!(houses(Some(&path)), Ok(b"{}".to_vec()));
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_saved_plan_ends_in_json() {
        assert_eq!(with_ending("a/House".into()), PathBuf::from("a/House.plandl.json"));
        assert_eq!(with_ending("a/House.json".into()), PathBuf::from("a/House.json"));
        assert_eq!(with_ending("a/No. 5".into()), PathBuf::from("a/No. 5.plandl.json"));
    }
}
