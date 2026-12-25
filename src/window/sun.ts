// The viewer's Sun panel, whose place and north are the person's own: the viewer tells them only while the panel is open.

import type { SunView, ViewerHandle } from "@plandl/viewer";

/** Opens the panel, if it is not open, as a press on its button does, and gives what it shows. */
export function openSun(viewer: ViewerHandle): SunView {
  const { sun } = viewer.state();
  if (sun) return sun;
  viewer.element.querySelector<HTMLButtonElement>(".plandl-sun-toggle")?.click();
  const opened = viewer.state().sun;
  if (!opened) throw new Error("The Sun panel did not open.");
  return opened;
}
