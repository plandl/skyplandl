//! The menu bar. What the app does itself goes to the window by its id; the rest is the system's.

use tauri::menu::{AboutMetadata, Menu, MenuBuilder, MenuItem, MenuItemBuilder, SubmenuBuilder};
use tauri::{AppHandle, Wry};

pub const QUIT: &str = "quit";

pub fn menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let item = |text: &str, id: &str, keys: &str| -> tauri::Result<MenuItem<Wry>> {
        let item = MenuItemBuilder::with_id(id, text);
        if keys.is_empty() { item } else { item.accelerator(keys) }.build(app)
    };
    let key = item("Settings…", "key", "CmdOrCtrl+,")?;
    // Not the system's own Quit, which would not ask about a plan that is not saved.
    let quit = item("Quit SkyPlanDL", QUIT, "CmdOrCtrl+Q")?;

    let file = SubmenuBuilder::new(app, "File")
        .item(&item("New Plan", "new", "CmdOrCtrl+N")?)
        .item(&item("Open…", "open", "CmdOrCtrl+O")?)
        .separator()
        .item(&item("Save", "save", "CmdOrCtrl+S")?)
        .item(&item("Save As…", "save-as", "CmdOrCtrl+Shift+S")?);
    let file = if cfg!(target_os = "macos") { file.separator().close_window() } else { file.separator().item(&key).item(&quit) }.build()?;
    let edit = SubmenuBuilder::new(app, "Edit")
        .item(&item("Undo Step", "undo", "CmdOrCtrl+Z")?)
        .item(&item("Redo Step", "redo", "CmdOrCtrl+Shift+Z")?)
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;
    let voice = SubmenuBuilder::new(app, "Voice")
        .item(&item("Start, or Mute", "mute", "CmdOrCtrl+Shift+M")?)
        .item(&item("Stop What Is Being Done", "stop", "CmdOrCtrl+.")?)
        .separator()
        .item(&item("Watch the Demo", "demo", "")?)
        .build()?;
    let view = SubmenuBuilder::new(app, "View").item(&item("Show or Hide the Conversation", "talk", "CmdOrCtrl+\\")?).separator().fullscreen().build()?;
    let window = SubmenuBuilder::new(app, "Window").minimize().maximize().build()?;

    let menu = MenuBuilder::new(app);
    let menu = if cfg!(target_os = "macos") {
        let own = SubmenuBuilder::new(app, "SkyPlanDL").about(Some(AboutMetadata::default())).separator().item(&key).separator();
        menu.item(&own.hide().hide_others().show_all().separator().item(&quit).build()?)
    } else {
        menu
    };
    menu.items(&[&file, &edit, &voice, &view, &window]).build()
}
