// Run with: node --test
const test = require('node:test');
const assert = require('node:assert');
require('../js/image-map.js');
const { analyse, setColours, makeImageMap } = globalThis.KnotImage;

/** Draw with 4 x 4 samples a pixel, so edges are soft like those of a real export. */
function picture(w, h, colourAt) {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const sum = [0, 0, 0, 0];
    for (let k = 0; k < 16; k++) colourAt(x + (k % 4 + 0.5) / 4, y + ((k >> 2) + 0.5) / 4).forEach((v, i) => { sum[i] += v / 16; });
    d.set(sum, (y * w + x) * 4);
  }
  return d;
}
const WHITE = [255, 255, 255, 255], RED = [200, 16, 24, 255], BLACK = [20, 20, 20, 255], NONE = [0, 0, 0, 0];
const ring = (x, y) => { const r = Math.hypot(x - 100, y - 100); return r < 70 ? RED : r < 74 ? BLACK : WHITE; };

test('soft edges do not become extra yarns', () => {
  const s = analyse(picture(200, 200, ring), 200, 200);
  assert.ok(s.flat);
  assert.deepEqual([...s.palette].sort(), ['#141414', '#c81018', '#ffffff']);
});

test('an outline thinner than a knot still closes around its fill', () => {
  const s = analyse(picture(200, 200, ring), 200, 200);
  const m = makeImageMap(s, { area: { x: 0, y: 0, w: 200, h: 200 }, cols: 35 }); // the line is 0.7 of a knot
  const red = s.palette.indexOf('#c81018') + 1, white = s.palette.indexOf('#ffffff') + 1;
  let open = 0;
  m.cells.forEach((v, i) => { if (v === red) for (const j of [i - 1, i + 1, i - 35, i + 35]) open += m.cells[j] === white; });
  assert.equal(open, 0);
  assert.equal(m.counts.reduce((a, b) => a + b), 35 * 35);
});

test('transparent areas are ground, and the empty margin can be trimmed', () => {
  const s = analyse(picture(100, 80, (x, y) => x > 20 && x < 60 && y > 30 && y < 50 ? RED : NONE), 100, 80);
  assert.deepEqual(s.bounds, { x: 20, y: 30, w: 40, h: 20 });
  const m = makeImageMap(s, { area: { x: 0, y: 0, w: 100, h: 80 }, cols: 50 });
  assert.equal(m.cells[0], 0);
  assert.equal(m.counts[1], 200);
  assert.throws(() => analyse(picture(9, 9, () => NONE), 9, 9), /transparent/);
});

test('a gradient is treated as a photo, and the colour count is respected', () => {
  const s = analyse(picture(160, 120, (x, y) => [x * 1.5, y * 2, 255 - x, 255]), 160, 120);
  assert.equal(s.flat, false);
  for (const n of [2, 7, 32]) {
    setColours(s, n);
    assert.equal(s.palette.length, n);
    const m = makeImageMap(s, { area: { x: 0, y: 0, w: 160, h: 120 }, cols: 300 }); // more knots than pixels
    assert.equal(m.counts.reduce((a, b) => a + b), 300 * 225);
    assert.equal(m.counts[0], 0);
  }
});
