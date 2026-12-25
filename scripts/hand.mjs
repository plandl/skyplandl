// A made-up pointer for the app's window: `hand` finds a thing on the drawing by what it is, and presses and drags it, or presses the 3D model. Such
// a pointer cannot be captured, so its events are sent to the drawing itself.

/** The script for the page. */
export const HAND = `(HTMLElement.prototype.setPointerCapture = () => {}, HTMLElement.prototype.releasePointerCapture = () => {}, window.hand = {
  event(type, x, y, buttons) { const target = document.querySelector('.plandl-drawing > svg'); target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: type === 'pointermove' ? -1 : 0, buttons, pointerId: 1, isPrimary: true, pointerType: 'mouse' })); },
  spot(test) { const e = skyplandl.editor; const thing = e.all().find(test); const panel = e.panels(e.plan)[0]; if (thing.handle) return e.handleAt(thing, panel); if (thing.shape.length === 2) { const [a, b] = thing.shape; return panel.out({ x: a.x + (b.x - a.x) * 0.07, y: a.y + (b.y - a.y) * 0.07 }); } return panel.out(thing.at); },
  /** Presses and lets go on the 3D model, so many pixels further on. */
  model(x, y, by = 0) { const target = document.querySelector('.plandl-3d canvas'); const send = (type, at, buttons) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: at, clientY: y, button: type === 'pointermove' ? -1 : 0, buttons, pointerId: 1, isPrimary: true, pointerType: 'mouse' })); send('pointerdown', x, 1); if (by) for (let step = 1; step <= 4; step += 1) send('pointermove', x + (by * step) / 4, 1); send('pointerup', x + by, 0); },
  pixels(mm) { const e = skyplandl.editor; return mm * e.panels(e.plan)[0].scale; }
}, true)`;
