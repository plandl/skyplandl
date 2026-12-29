// The viewer's Sun strip, whose place and north are the person's own: the viewer tells them only while the strip is open or
// lights the model. In 3D a day or an hour chosen there lights the model with the strip shut as well, until its Reset.

import type { SunView, ViewerHandle } from "@plandl/viewer";
import type { SunStrip } from "../engine/director.ts";

const button = ({ element }: ViewerHandle, name: string): HTMLButtonElement => {
  const found = element.querySelector<HTMLButtonElement>(`.plandl-sun-${name}`);
  if (!found) throw new Error(`The Sun strip has no ${name}.`);
  return found;
};

export function sunStrip(viewer: ViewerHandle): SunStrip {
  const { sun } = viewer.state();
  const open = button(viewer, "toggle").getAttribute("aria-expanded") === "true";
  // Reset is greyed while nothing is chosen.
  return { shown: sun !== undefined, open, chosen: !button(viewer, "reset").disabled };
}

/** Opens the strip, if the sun is not shown, as a press on its button does, and gives what it shows. */
export function openSun(viewer: ViewerHandle): SunView {
  const { sun } = viewer.state();
  if (sun) return sun;
  button(viewer, "toggle").click();
  const opened = viewer.state().sun;
  if (!opened) throw new Error("The Sun strip did not open.");
  return opened;
}

/** No day and no hour is chosen any more; the place and north stay. */
export function resetSun(viewer: ViewerHandle): void {
  const held = document.activeElement;
  button(viewer, "reset").click();
  // The viewer takes the focus to the strip.
  if (held instanceof HTMLElement && held !== document.activeElement) held.focus({ preventScroll: true });
}
