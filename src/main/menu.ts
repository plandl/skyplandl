import { Menu } from "electron";
import type { MenuItemConstructorOptions } from "electron";
import type { MenuCommand } from "../shared/api.ts";

export function setMenu(send: (command: MenuCommand) => void, developer: boolean): void {
  const item = (label: string, command: MenuCommand, accelerator?: string): MenuItemConstructorOptions => ({ label, click: () => send(command), ...(accelerator ? { accelerator } : {}) });
  const mac = process.platform === "darwin";
  const template: MenuItemConstructorOptions[] = [
    ...(mac
      ? [{ role: "appMenu", submenu: [{ role: "about" }, { type: "separator" }, item("API Key…", "key", "Cmd+,"), { type: "separator" }, { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" }, { role: "quit" }] } as MenuItemConstructorOptions]
      : []),
    {
      label: "File",
      submenu: [
        item("New Plan", "new", "CmdOrCtrl+N"),
        item("Open…", "open", "CmdOrCtrl+O"),
        { type: "separator" },
        item("Save", "save", "CmdOrCtrl+S"),
        item("Save As…", "save-as", "CmdOrCtrl+Shift+S"),
        ...(mac ? [] : [{ type: "separator" } as const, item("API Key…", "key"), { role: "quit" } as const])
      ]
    },
    {
      label: "Edit",
      submenu: [
        item("Undo Step", "undo", "CmdOrCtrl+Z"),
        item("Redo Step", "redo", "CmdOrCtrl+Shift+Z"),
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" }
      ]
    },
    {
      label: "Voice",
      submenu: [item("Start, or Mute", "mute", "CmdOrCtrl+M"), item("Stop What Is Being Done", "stop", "CmdOrCtrl+."), { type: "separator" }, item("Watch the Demo", "demo")]
    },
    { label: "View", submenu: [{ role: "togglefullscreen" }, ...(developer ? [{ role: "toggleDevTools" } as const, { role: "reload" } as const] : [])] },
    { role: "windowMenu" }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
