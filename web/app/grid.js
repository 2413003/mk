// Where an arrow key, Home or End takes the keyboard in a grid of buttons: the Mines tiles, the Keno
// numbers, the roulette table. Plain geometry with no page code, so the tests read it too.
//
// It is given each cell's box as drawn and answers with the cell to move to, so movement follows the
// layout on screen at any width: the roulette table is six numbers across on a phone and twelve on a
// desk, with wider cells above and below them.
//
// Left and Right run through the cells in reading order and carry on into the next row. Up and Down go
// to the cell straight above or below the middle of this one. Home and End go to the ends of the row,
// and with Ctrl (or Cmd) to the first and last cell of the grid. At an edge the answer is the cell you
// are on. Any other key is not ours, nor is an arrow with a modifier held (screen readers and browsers
// use those): the answer is null and the key is left alone.

const NEAR = 0.5; // boxes are in CSS pixels: within half a pixel counts as the same

// The cells sorted into rows as they are drawn, each row left to right.
function rowsOf(boxes) {
  const mid = (b) => (b.top + b.bottom) / 2;
  const order = boxes.map((_, i) => i).sort((a, b) => mid(boxes[a]) - mid(boxes[b]));
  const rows = [];
  for (const i of order) {
    const row = rows[rows.length - 1];
    if (row && mid(boxes[i]) < row.bottom - NEAR) row.cells.push(i);
    else rows.push({ bottom: boxes[i].bottom, cells: [i] });
  }
  return rows.map((row) => row.cells.sort((a, b) => boxes[a].left - boxes[b].left));
}

export function nextCell(boxes, from, key, { altKey, ctrlKey, metaKey, shiftKey } = {}) {
  const arrow = key === 'ArrowLeft' || key === 'ArrowRight' || key === 'ArrowUp' || key === 'ArrowDown';
  const ends = key === 'Home' || key === 'End';
  const whole = !!(ctrlKey || metaKey);
  if (!(arrow || ends) || altKey || shiftKey || (arrow && whole) || !boxes[from]) return null;

  const rows = rowsOf(boxes);
  const r = rows.findIndex((cells) => cells.includes(from));
  const row = rows[r];
  const c = row.indexOf(from);
  const lastOf = (cells) => cells[cells.length - 1];

  if (key === 'Home') return whole ? rows[0][0] : row[0];
  if (key === 'End') return lastOf(whole ? lastOf(rows) : row);
  if (key === 'ArrowLeft') return c > 0 ? row[c - 1] : r > 0 ? lastOf(rows[r - 1]) : from;
  if (key === 'ArrowRight') return c < row.length - 1 ? row[c + 1] : r < rows.length - 1 ? rows[r + 1][0] : from;

  // Up or down: in the next row that way, the cell sharing the most width with this one; between equals,
  // the one whose middle is nearest; between those, the leftmost.
  const target = rows[key === 'ArrowUp' ? r - 1 : r + 1];
  if (!target) return from;
  const me = boxes[from];
  const centre = (b) => (b.left + b.right) / 2;
  let best = from, bestShared = -1, bestGap = Infinity;
  for (const i of target) {
    const b = boxes[i];
    const shared = Math.max(0, Math.min(me.right, b.right) - Math.max(me.left, b.left));
    const gap = Math.abs(centre(b) - centre(me));
    if (shared > bestShared + NEAR || (Math.abs(shared - bestShared) <= NEAR && gap < bestGap - NEAR)) { best = i; bestShared = shared; bestGap = gap; }
  }
  return best;
}
