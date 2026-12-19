// Where the keyboard goes while a dialog is open, and what the dialog shuts off behind it.
// Plain logic with no page code, so the tests read it too. The page side is Dialog in ui.js.
//
// A dialog here is modal: while it is open it is the only part of the page that can be used. Tab and
// Shift+Tab go round the controls inside it and never leave, and the rest of the page is switched off
// (inert) until the dialog closes.

// The control Tab should move to. `count` is how many controls in the dialog take the Tab key, and `at`
// is the place of the one that has focus, or -1 when focus is anywhere else: on the dialog's title, or
// lost. The answer is the place to move to; -1 for the title, when the dialog has no control to go to;
// or null to leave the key alone, because the browser's own next stop is already inside the dialog.
export function tabTo(count, at, shiftKey) {
  if (!(count > 0)) return -1;
  if (!(at >= 0 && at < count)) return shiftKey ? count - 1 : 0;
  if (!shiftKey && at === count - 1) return 0;
  if (shiftKey && at === 0) return count - 1;
  return null;
}

// Everything on the page that is not `el` and does not contain it: the siblings of `el`, then the
// siblings of each thing that contains it, up to `top`. Switching these off switches off the whole page
// behind a dialog, wherever in the page the dialog sits. It reads only parentElement and children.
export function outside(el, top) {
  const found = [];
  for (let node = el; node && node !== top && node.parentElement; node = node.parentElement) {
    for (const other of node.parentElement.children) if (other !== node) found.push(other);
  }
  return found;
}
