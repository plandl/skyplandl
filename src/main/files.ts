// Plans on disk: .plandl.json files, opened and saved where the person says.

import { readFile, rename, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { dialog } from "electron";
import type { BrowserWindow } from "electron";
import type { FileResult } from "../shared/api.ts";

const FILTERS = [{ name: "PlanDL plan", extensions: ["plandl.json", "json"] }];
const LARGEST = 5_000_000;

export async function readPlan(path: string): Promise<FileResult> {
  try {
    if ((await stat(path)).size > LARGEST) return { path, problem: "The file is too large to be a floor plan." };
    return { path, text: await readFile(path, "utf8") };
  } catch {
    return { path, problem: `${basename(path)} cannot be read.` };
  }
}

/** Written beside the old file and then put in its place, so a failure never leaves half a plan. */
export async function writePlan(path: string, text: string): Promise<FileResult> {
  const beside = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`);
  try {
    await writeFile(beside, text, "utf8");
    await rename(beside, path);
    return { path };
  } catch {
    return { path, problem: `${basename(path)} cannot be saved there.` };
  }
}

export async function openPlan(window: BrowserWindow): Promise<FileResult> {
  const { filePaths } = await dialog.showOpenDialog(window, { filters: FILTERS, properties: ["openFile"] });
  return filePaths[0] ? readPlan(filePaths[0]) : {};
}

export async function savePlan(window: BrowserWindow, text: string, path: string | undefined, name: string): Promise<FileResult> {
  if (path) return writePlan(path, text);
  const { filePath } = await dialog.showSaveDialog(window, { filters: FILTERS, defaultPath: `${name}.plandl.json` });
  if (!filePath) return {};
  return writePlan(filePath.endsWith(".json") ? filePath : `${filePath}.plandl.json`, text);
}
