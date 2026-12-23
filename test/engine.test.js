// Run with: node --test
const test = require('node:test');
const assert = require('node:assert');
require('../js/engine.js');
const { flattenPath, rasterShape, resolveShapes, makeKnotMap } = globalThis.KnotEngine;
const I = [1, 0, 0, 1, 0, 0];
const raster = (d, o) => rasterShape(flattenPath(d, I, 0.01), { fill: true, knots: 1, ...o });
const count = (g, v) => g.cells.reduce((n, c) => n + (c === v), 0);
const at = (g, c, r) => c < g.c0 || c >= g.c0 + g.W ? 0 : g.cells[(r - g.r0) * g.W + c - g.c0];
const circle = (x, y, r) => `M${x - r} ${y}a${r} ${r} 0 1 1 ${2 * r} 0a${r} ${r} 0 1 1 ${-2 * r} 0Z`;

test('path syntax: relative moves, packed arc flags, implicit lines', () => {
  const [a, b] = flattenPath('m1 1 2 0 0 2zm10 0h2v2z', I, 0.01);
  assert.deepEqual(a.pts, [1, 1, 3, 1, 3, 3]);
  assert.deepEqual(b.pts, [11, 1, 13, 1, 13, 3]);
  const [c] = flattenPath('M0 0a5 5 0 0110 0', I, 0.01);
  assert.ok(Math.abs(c.pts.at(-2) - 10) < 1e-9 && Math.min(...c.pts) < -4.9);
});

test('straight outlines are exactly as many knots wide as asked, at any grid offset', () => {
  for (let o = 0; o < 1; o += 0.125) for (const knots of [1, 2, 3, 4]) {
    const g = raster(`M${5 + o} ${5 + o}h30v30h-30Z`, { knots });
    let left = 0;
    for (let c = 0; c < 20; c++) left += at(g, c, 20) === 2;
    assert.equal(left, knots, `offset ${o}, ${knots} knots`);
  }
});

test('one-knot outlines never break, double up, or let fill leak', () => {
  for (let r = 3; r < 25; r += 0.37) for (const o of [0, 0.21, 0.5, 0.83]) {
    const g = raster(circle(30 + o, 30 - o, r));
    for (let y = 1; y < g.H - 1; y++) for (let x = 1; x < g.W - 1; x++) {
      const i = y * g.W + x, n4 = [i - 1, i + 1, i - g.W, i + g.W].map(j => g.cells[j]);
      if (g.cells[i] === 1) assert.ok(!n4.includes(0), `leak at r=${r}`);
      const block = [i, i + 1, i + g.W, i + g.W + 1].every(j => g.cells[j] === 2);
      assert.ok(!block, `2x2 block at r=${r}`);
      if (g.cells[i] === 2) {
        let near = 0;
        for (const dy of [-1, 0, 1]) for (const dx of [-1, 0, 1]) near += (dx || dy) && g.cells[i + dy * g.W + dx] === 2;
        assert.equal(near, 2, `spur or double at r=${r}`);
      }
    }
    assert.ok(count(g, 1) > 0);
  }
});

test('no outline leaves a lone knot on a flat curve top', () => {
  for (const knots of [1, 2, 3]) for (let o = 0; o < 1; o += 0.02) {
    const g = raster(circle(40, 40 + o, 30), { knots });
    for (const v of [1, 2]) { // topmost row of fill, then of the whole shape
      const top = g.cells.findIndex(c => c === v), r = Math.floor(top / g.W);
      const run = g.cells.slice(r * g.W, (r + 1) * g.W).filter(c => c === v).length;
      assert.ok(run > 1, `${knots} knots, offset ${o}`);
    }
  }
});

test('a narrow notch closes into one straight line', () => {
  // Both sides of the notch fall within one knot of each other.
  for (let o = 0; o < 1; o += 0.1) {
    const g = raster(`M${2 + o} 2H${19.6 + o}L${19.9 + o} 25L${20.2 + o} 2H${38 + o}V40H${2 + o}Z`);
    const cols = [];
    for (let r = 5; r < 23; r++) {
      const hit = [];
      for (let c = 15; c < 26; c++) if (at(g, c, r) === 2) hit.push(c);
      assert.equal(hit.length, 1, `offset ${o}, row ${r}`);
      cols.push(hit[0]);
    }
    const steps = cols.filter((c, i) => i && c !== cols[i - 1]).length;
    assert.ok(steps <= 1, `wobbles at offset ${o}: ${cols}`);
  }
});

test('holes stay open', () => {
  const g = raster(circle(20, 20, 15) + circle(20, 20, 6), { evenOdd: true });
  assert.equal(at(g, 20, 20), 0);
  assert.equal(at(g, 10, 20), 1);
});

test('hairline and sub-knot fills survive', () => {
  const g = raster('M2 2L40 21.3L40 21.5L2 2.2Z', { knots: 0 });
  for (let c = 3; c < 39; c++) {
    let hit = false;
    for (let r = g.r0; r < g.r0 + g.H; r++) hit ||= at(g, c, r) === 1;
    assert.ok(hit, `gap at column ${c}`);
  }
  assert.ok(count(raster(circle(5.4, 5.4, 0.2), { knots: 0 }), 1) >= 1);
});

test('a fill and outline exported as two copies become one shape', () => {
  const subpaths = flattenPath(circle(5, 5, 4), I, 0.01);
  const base = { subpaths, fill: null, stroke: null, strokeWidth: 0 };
  const out = resolveShapes([{ ...base, fill: '#ff0000' }, { ...base, stroke: '#000000', strokeWidth: 1 }]);
  assert.equal(out.length, 1);
  assert.equal(out[0].stroke, '#000000');
});

test('every knot is counted; outline width follows grid density and overrides', () => {
  const shapes = [{ subpaths: flattenPath(circle(50, 50, 40), I, 0.01), fill: '#ff0000', stroke: '#000000', strokeWidth: 4 }];
  const area = { x: 0, y: 0, w: 100, h: 100 };
  const m = makeKnotMap(shapes, { area, cols: 100 });
  assert.equal(m.outlines[0].knots, 4);
  assert.deepEqual([m.cols, m.rows], [101, 101]); // odd, so the centred circle has a middle knot
  assert.equal(m.counts.reduce((a, b) => a + b), 101 * 101);
  assert.equal(makeKnotMap(shapes, { area, cols: 10 }).outlines[0].knots, 1);
  assert.equal(makeKnotMap(shapes, { area, cols: 100, widths: { '#000000/4': 2 } }).outlines[0].knots, 2);
  assert.equal(makeKnotMap(shapes, { area, cols: 100, knotHeight: 0.5 }).rows, 203);
});

test('straightening keeps sharp tips and never opens a gap in the line', () => {
  const tip = raster('M20 3L26 30H14Z');
  assert.ok(tip.cells.some((v, i) => v === 2 && Math.floor(i / tip.W) + tip.r0 <= 3), 'tip was shortened');
  for (let a = 0; a < 6.28; a += 0.05) { // a thin, rotating petal with a notch
    const p = (x, y) => `${30 + x * Math.cos(a) - y * Math.sin(a)} ${30 + x * Math.sin(a) + y * Math.cos(a)}`;
    const g = raster(`M${p(-20, 0)}C${p(-8, -14)} ${p(8, -14)} ${p(20, -2)}L${p(2, 0)}L${p(20, 2)}C${p(8, 14)} ${p(-8, 14)} ${p(-20, 0)}Z`);
    for (let i = 0; i < g.cells.length; i++) {
      if (g.cells[i] === 1) for (const j of [i - 1, i + 1, i - g.W, i + g.W]) assert.notEqual(g.cells[j], 0, `leak at ${a}`);
    }
    assert.ok(count(g, 1) > 100);
  }
});

test('outline widths far from the drawing are flagged', () => {
  const shapes = [{ subpaths: flattenPath(circle(50, 50, 40), I, 0.01), fill: '#ff0000', stroke: '#000000', strokeWidth: 1.3 }];
  const off = cols => makeKnotMap(shapes, { area: { x: 0, y: 0, w: 100, h: 100 }, cols }).outlines[0].off;
  assert.ok(off(100) < -0.2);
  assert.equal(off(77), 0);
  assert.ok(off(40) > 0.5);
});

test('rectangles keep all four corners, at any grid offset', () => {
  for (let o = 0; o < 1; o += 0.05) for (const knots of [1, 2, 3]) {
    const g = raster(`M${5 + o} ${5 + o / 2}h30v20h-30Z`, { knots });
    const used = [...g.cells.keys()].filter(i => g.cells[i]);
    const cs = used.map(i => i % g.W), rs = used.map(i => Math.floor(i / g.W));
    for (const c of [Math.min(...cs), Math.max(...cs)]) for (const r of [Math.min(...rs), Math.max(...rs)]) {
      assert.equal(g.cells[r * g.W + c], 2, `offset ${o}, ${knots} knots`);
    }
  }
});

/** Share of knots that differ from their mirror image about the knot (cx, cy), within `reach`. */
function uneven(m, cx, cy, reach) {
  const at = (c, r) => c < 0 || r < 0 || c >= m.cols || r >= m.rows ? 0 : m.cells[r * m.cols + c];
  let bad = 0;
  for (let y = -reach; y <= reach; y++) for (let x = -reach; x <= reach; x++) {
    if (at(cx + x, cy + y) !== at(cx - x, cy + y) || at(cx + x, cy + y) !== at(cx + x, cy - y)) bad++;
  }
  return bad;
}
const shape = (d, fill, stroke = null, strokeWidth = 0) => ({ subpaths: flattenPath(d, I, 0.01), fill, stroke, strokeWidth, evenOdd: false });

test('a round motif is even on all sides wherever it lands on the grid', () => {
  const leaf = (x, y, sx, sy) => `M${x + 8 * sx} ${y + 3 * sy}C${x + 12 * sx} ${y + 1 * sy} ${x + 18 * sx} ${y + 6 * sy} ${x + 19 * sx} ${y + 11 * sy}C${x + 12 * sx} ${y + 12 * sy} ${x + 8 * sx} ${y + 9 * sy} ${x + 8 * sx} ${y + 3 * sy}Z`;
  for (let t = 0; t < 60; t++) {
    const x = 40 + t * 0.173, y = 45 + t * 0.291;
    const m = makeKnotMap([
      shape('M0 0H100V100H0Z', '#eeeeee'),
      ...[[1, 1], [-1, 1], [1, -1], [-1, -1]].map(([a, b]) => shape(leaf(x, y, a, b), '#00aa00', '#003300', 1)),
      shape(circle(x, y, 8), '#aa0000', '#220000', 1.2), shape(circle(x, y, 4.4), '#ffffff'),
      shape(circle(x, y, 3.2), '#ddbb88'), shape(circle(x, y, 0.75), '#aa0000'),
    ], { area: { x: 0, y: 0, w: 100, h: 100 }, cols: 100 });
    const cx = Math.floor(x), cy = Math.floor(y);
    assert.equal(uneven(m, cx, cy, 21), 0, `centre at ${x}, ${y}`);
    // The centre dot is one knot, not a bar or a T.
    const dot = m.palette.indexOf('#aa0000') + 1;
    let n = 0;
    for (let r = -3; r <= 3; r++) for (let c = -3; c <= 3; c++) n += m.cells[(cy + r) * m.cols + cx + c] === dot;
    assert.equal(n, 1);
  }
});

test('a small disc is round, not a diamond, and a real diamond stays one', () => {
  const widths = (d, pupil, x, y) => {
    const art = [shape('M0 0H30V30H0Z', '#222266'), shape(d, '#ee8844')];
    if (pupil) art.push(shape(circle(x, y, pupil), '#111133'));
    const m = makeKnotMap(art, { area: { x: 0, y: 0, w: 30, h: 30 }, cols: 30 }), bg = m.palette.indexOf('#222266') + 1;
    return Array.from({ length: m.rows }, (_, r) => m.cells.slice(r * m.cols, (r + 1) * m.cols).filter(v => v !== bg).length).filter(Boolean);
  };
  for (let r = 2; r < 2.5; r += 0.03) for (let t = 0; t < 20; t++) {
    const x = 12 + t * 0.137, y = 13 + t * 0.211;
    assert.deepEqual(widths(circle(x, y, r), r / 2, x, y), [3, 5, 5, 5, 3], `radius ${r} at ${x}, ${y}`);
  }
  assert.deepEqual(widths('M12.5 10.4L14.6 12.5L12.5 14.6L10.4 12.5Z'), [1, 3, 5, 3, 1]);
});

test('shallow scallops are deepened enough to show, without changing the size of the border', () => {
  // Eight arcs around a centre; the dips between them face up, down, sideways and along the diagonals.
  const scallop = (r, bulge) => Array.from({ length: 9 }, (_, k) => {
    const a = k * Math.PI / 4, p = `${(50 + r * Math.cos(a)).toFixed(4)} ${(50 + r * Math.sin(a)).toFixed(4)}`;
    return k ? `A${bulge} ${bulge} 0 0 1 ${p}` : 'M' + p;
  }).join('') + 'Z';
  for (let cols = 55; cols <= 101; cols += 2) {
    const k = 100 / cols, m = makeKnotMap([shape(scallop(36, 17), '#222222'), shape(scallop(36 - 1.5 * k, 17 - 0.7 * k), '#eeccaa')],
      { area: { x: 0, y: 0, w: 100, h: 100 }, cols });
    const mid = (cols - 1) / 2, on = (c, r) => m.cells[r * cols + c] > 0;
    let top = 0, dip = 0, side = 0;
    while (!Array.from({ length: cols }, (_, c) => on(c, top)).some(Boolean)) top++;
    while (!on(mid, dip)) dip++;
    while (!Array.from({ length: cols }, (_, r) => on(side, r)).some(Boolean)) side++;
    assert.ok(dip - top >= 2, `${cols} knots: dip of ${dip - top}`);
    assert.equal(top, side);
    assert.equal(uneven(m, mid, mid, mid), 0, `${cols} knots`);
    assert.equal(piecesOf(m, '#222222'), 1, `${cols} knots`);
    assert.equal(contacts(m, '#eeccaa', null), 0, `${cols} knots`);
  }
});

test('asymmetric shapes and touching boxes are not moved', () => {
  const boxes = Array.from({ length: 8 }, (_, k) => shape(`M${k * 12.3} 0h12.3v50h-12.3Z`, k % 2 ? '#aa0000' : '#00aa00'));
  const m = makeKnotMap(boxes, { area: { x: 0, y: 0, w: 98.4, h: 50 }, cols: 98 });
  assert.equal(m.counts[0], 0, 'a gap opened between boxes');
  const bean = shape('M20 20C35 5 60 18 44 30C36 36 48 44 30 46C14 47 10 31 20 20Z', '#aa0000');
  const alone = makeKnotMap([bean], { area: { x: 0, y: 0, w: 80, h: 80 }, cols: 80 });
  const direct = rasterShape(bean.subpaths, { fill: true, knots: 0 });
  assert.equal(alone.counts[1], count(direct, 1));
});

/** Places where colour a touches colour b directly. */
function contacts(m, a, b) {
  const id = c => c ? m.palette.indexOf(c) + 1 : 0, A = id(a), B = id(b);
  let n = 0;
  for (let i = 0; i < m.cells.length; i++) if (m.cells[i] === A) {
    for (const j of [i - 1, i + 1, i - m.cols, i + m.cols]) n += m.cells[j] === B;
  }
  return n;
}

test('a rim showing around a smaller shape never breaks, even when thinner than a knot', () => {
  for (const rim of [0.25, 0.5, 0.8, 1.2]) for (let t = 0; t < 40; t++) {
    const x = 20 + t * 0.137, y = 20 + t * 0.211, r = 5 + t * 0.09;
    const m = makeKnotMap([shape(circle(x, y, r), '#222222'), shape(circle(x + 0.1, y, r - rim), '#aa4422')],
      { area: { x: 0, y: 0, w: 50, h: 50 }, cols: 50 });
    assert.ok(m.palette.length === 2 && m.counts[2] > 0);
    assert.equal(contacts(m, '#aa4422', null), 0, `rim ${rim}, radius ${r}`);
  }
});

test('a drawn outline is not covered by a fill laid on top of it', () => {
  for (let t = 0; t < 40; t++) {
    const x = 20 + t * 0.137, y = 20 + t * 0.211;
    const m = makeKnotMap([shape(circle(x, y, 8), '#222222', '#222222', 0.8), shape(circle(x, y, 7.9), '#aa4422')],
      { area: { x: 0, y: 0, w: 50, h: 50 }, cols: 50 });
    assert.equal(contacts(m, '#aa4422', null), 0);
  }
});

test('a thin line between neighbouring shapes stays, but shapes that share an edge still touch', () => {
  for (let t = 0; t < 40; t++) {
    const x = 5 + t * 0.137, box = (a, b) => `M${x + a} 8L${x + b} 8.4V24.1L${x + a} 24Z`;
    const pair = gap => makeKnotMap([shape(`M${x - 2} 6L${x + 24} 6.3V26.2L${x - 2} 26Z`, '#222222'),
      shape(box(0, 10), '#aa4422'), shape(box(10 + gap, 21), '#44aa22')], { area: { x: 0, y: 0, w: 40, h: 32 }, cols: 40 });
    assert.equal(contacts(pair(0.4), '#aa4422', '#44aa22'), 0, `offset ${t}`);
    assert.ok(contacts(pair(0), '#aa4422', '#44aa22') > 10, `offset ${t}`);
  }
});

test('the outline of a real medallion is never broken by repairs to the petals around it', () => {
  // Needs the drawing it was found in; skipped when that file is not there.
  const file = require('node:path').join(__dirname, '..', 'design (15).svg');
  if (!require('node:fs').existsSync(file)) return;
  const text = require('node:fs').readFileSync(file, 'utf8'), get = (s, k) => (s.match(new RegExp(`(?:^|\\s)${k}="([^"]*)"`)) || [])[1];
  const color = v => !v || v === 'none' ? null : v.toLowerCase();
  const art = KnotEngine.resolveShapes([...text.matchAll(/<(path|circle)\s([^>]*)>/g)].map(([, tag, a]) => {
    const stroke = color(get(a, 'stroke')), d = tag === 'path' ? get(a, 'd') : circle(+get(a, 'cx'), +get(a, 'cy'), +get(a, 'r'));
    return { ...shape(d, color(get(a, 'fill') || '#000000'), stroke, stroke ? +(get(a, 'stroke-width') || 1) : 0), evenOdd: get(a, 'fill-rule') === 'evenodd' };
  }));
  for (const cols of [57, 67, 71, 85, 99]) {
    const m = makeKnotMap(art, { area: KnotEngine.artworkBounds(art), cols });
    // The dark outline, and the half-knot strip of tan between it and the white line.
    for (const line of ['#75543b', '#8f755b']) assert.equal(piecesOf(m, line), 1, `${line} at ${cols} knots`);
  }
});

/** Separate pieces of a colour, counting knots that touch at a corner as joined. */
function piecesOf(m, color) {
  const v = m.palette.indexOf(color) + 1, seen = new Set();
  let n = 0;
  m.cells.forEach((x, s) => {
    if (x !== v || seen.has(s)) return;
    n++; seen.add(s);
    const todo = [s];
    for (const i of todo) for (let y = -1; y <= 1; y++) for (let d = -1; d <= 1; d++) {
      const c = i % m.cols + d, j = i + y * m.cols + d;
      if (c >= 0 && c < m.cols && m.cells[j] === v && !seen.has(j)) { seen.add(j); todo.push(j); }
    }
  });
  return n;
}

test('a thin line left showing between separate fills never breaks', () => {
  // One dark shape with a band and a wreath of petals on top, all in one path: the dark line is only a gap.
  const petals = Array.from({ length: 14 }, (_, k) => {
    const p = (r, t) => { const a = (k + t) * Math.PI / 7; return `${(100 + r * Math.cos(a)).toFixed(3)} ${(100 + r * Math.sin(a)).toFixed(3)}`; };
    return `M${p(72, -0.42)}L${p(84, -0.4)}L${p(93, 0)}L${p(84, 0.4)}L${p(72, 0.42)}A72 72 0 0 0 ${p(72, -0.42)}Z`;
  }).join('');
  const art = [shape(circle(100, 100, 97), '#882211'), shape(circle(100, 100, 70.8) + circle(100, 100, 55) + petals, '#cc5544')];
  art[1].evenOdd = true;
  art.push(shape(circle(100, 100, 55), '#112244'));
  for (let cols = 81; cols <= 211; cols += 5) {
    const m = makeKnotMap(art, { area: { x: 0, y: 0, w: 200, h: 200 }, cols });
    assert.equal(piecesOf(m, '#882211'), 1, `${cols} knots`);
  }
});

test('a real outline has the same number of knots in every column or row, on curves too', () => {
  for (const knots of [2, 3]) for (let t = 0; t < 12; t++) {
    const g = raster(circle(40 + t * 0.17, 40 + t * 0.29, 20 + t * 0.23), { knots }), run = (i, d) => {
      let n = 1;
      for (let j = i + d; g.cells[j] === 2; j += d) n++;
      for (let j = i - d; g.cells[j] === 2; j -= d) n++;
      return n;
    };
    let off = 0, all = 0;
    g.cells.forEach((v, i) => { if (v === 2) { all++; off += Math.min(run(i, 1), run(i, g.W)) !== knots; } });
    assert.ok(off <= 0.12 * all, `${off} of ${all} at ${knots} knots`); // only where the direction changes
  }
});

test('a strip between two fills is one width all the way round, and goes up with the knot count', () => {
  // A lopsided blob inside a slightly larger copy: no stroke anywhere, the outline is just what shows.
  const blob = (r, seg = 180) => 'M' + Array.from({ length: seg }, (_, k) => {
    const a = k / seg * 2 * Math.PI, d = r + 5 * Math.sin(3 * a + 0.4) + 3 * Math.cos(2 * a);
    return `${(50 + d * Math.cos(a)).toFixed(3)} ${(50 + d * Math.sin(a)).toFixed(3)}`;
  }).join('L') + 'Z';
  const seen = new Set();
  for (const cols of [70, 80, 100, 130, 160, 190]) {
    const m = makeKnotMap([shape(blob(36), '#992211'), shape(blob(34.4), '#eeccaa')], { area: { x: 0, y: 0, w: 100, h: 100 }, cols });
    const line = m.lines.find(l => m.palette[l.v - 1] === '#992211'), want = Math.max(1, Math.round(1.6 * cols / 100));
    assert.equal(line.knots, want, `${cols} knots`);
    const at = new Set([...m.cells.keys()].filter(i => m.cells[i] === line.v));
    assert.ok(globalThis.KnotLines.lineFaults(at, want, m.cols) <= 0.12 * at.size, `${cols} knots`);
    assert.equal(contacts(m, '#eeccaa', null), 0, `${cols} knots: the fill leaks`);
    seen.add(want);
  }
  assert.deepEqual([...seen], [1, 2, 3]);
});

const polygon = (points, fill) => shape('M' + points + 'Z', fill);

test('an edge that is a degree off level or upright is drawn without a step', () => {
  // From a real drawing: the band under the triangle falls 11 units over 619.
  const turn = points => points.split(' ').map(p => p.split(',').reverse().join(',')).join(' ');
  const navy = '495,13 612,13 817,211 1030,378 1030,558 611,934 0,944 0,602 258,839 407,837 27,484 418,129 818,481 199,492 567,834 574,834 964,471 736,287 495,58';
  const teal = '521,39 601,39 799,229 1030,411 1030,523 601,908 0,918 0,637 249,865 471,861 65,484 418,163 750,456 135,467 557,859 584,859 1004,469 753,268 521,47';
  for (const upright of [false, true]) for (let cols = 47; cols <= 160; cols += 3) {
    const to = upright ? turn : p => p, w = upright ? 960 : 1030, h = upright ? 1030 : 960;
    const m = makeKnotMap([shape(`M0 0H${w}V${h}H0Z`, '#e8e4d9'), polygon(to(navy), '#152835'), polygon(to(teal), '#058c9c')],
      { area: { x: 0, y: 0, w, h }, cols });
    const dark = m.palette.indexOf('#152835') + 1, C = x => Math.round(x / m.cellW), from = C(260), end = C(690), seen = new Set();
    for (let a = from; a <= end; a++) {
      const rows = [];
      for (let b = C(440); b <= C(520); b++) if (m.cells[upright ? a * m.cols + b : b * m.cols + a] === dark) rows.push(b);
      seen.add(rows.join());
    }
    assert.equal(seen.size, 1, `${cols} knots${upright ? ', upright' : ''}: ${[...seen].join(' | ')}`);
    assert.ok(![...seen][0].includes(',,') && [...seen][0].length, 'the band is gone');
  }
});

test('squaring up leaves real slopes, curves and slivers alone, and keeps shared edges shared', () => {
  const { snapEdges } = globalThis.KnotSnap, line = (...pts) => ({ pts, closed: true });
  const same = l => assert.deepEqual(snapEdges([l])[0].pts, l.pts);
  same(line(0, 0, 40, 3, 40, 20, 0, 20));       // 4 degrees
  same(line(0, 0, 200, 5, 200, 40, 0, 40));     // 1.4 degrees, but five knots in all
  same(line(0, 0, 30, 0, 0, 0.4));              // the point of a sliver
  const [a, b] = snapEdges([line(0, 0, 60, 0, 60, 11, 0, 10), line(0, 10, 30, 10.5, 30, 20, 0, 20)]);
  assert.deepEqual([a.pts[5], a.pts[7]], [10.5, 10.5]);
  assert.ok(Math.abs(b.pts[1] - 10.5) < 1e-9 && Math.abs(b.pts[3] - 10.5) < 1e-9);
  // A corner slides along the slope it joins, so the slope keeps its direction.
  const [c] = snapEdges([line(0, 0, 40, 0.8, 60, 20.8, 0, 30)]);
  assert.ok(Math.abs((c.pts[5] - c.pts[3]) / (c.pts[4] - c.pts[2]) - 1) < 1e-9);
});

test('a shape laid inside another leaves a band of whole knots, with clean corners', () => {
  const art = [shape('M0 0H1030V960H0Z', '#e8e4d9'),
    polygon('495,13 612,13 817,211 1030,378 1030,558 611,934 0,944 0,602 258,839 407,837 27,484 418,129 818,481 199,492 567,834 574,834 964,471 736,287 495,58', '#152835'),
    polygon('521,39 601,39 799,229 1030,411 1030,523 601,908 0,918 0,637 249,865 471,861 65,484 418,163 750,456 135,467 557,859 584,859 1004,469 753,268 521,47', '#058c9c'),
    polygon('261,383 415,242 562,383', '#ffffff'), polygon('326,356 415,276 499,356', '#b86e4e')];
  for (let cols = 40; cols <= 120; cols += 1) {
    const m = makeKnotMap(art, { area: { x: 0, y: 0, w: 1030, h: 960 }, cols }), id = c => m.palette.indexOf(c) + 1;
    const column = c => Array.from({ length: m.rows }, (_, r) => m.cells[r * cols + c]);
    // The long slope at the lower right: every column has the same number of navy knots there.
    const slope = new Set();
    for (let c = Math.ceil(700 / m.cellW); c < 960 / m.cellW; c++) {
      const col = column(c), last = col.lastIndexOf(id('#152835'));
      let n = 0;
      while (col[last - n] === id('#152835')) n++;
      slope.add(n);
    }
    assert.equal(slope.size, 1, `${cols} knots: ${[...slope]}`);
    // The inner triangle is all inside the outer one, and neither has loose knots.
    assert.equal(contacts(m, '#b86e4e', '#058c9c'), 0, `${cols} knots`);
    // The navy outline is cut in two where the teal runs off the sides of the piece.
    for (const [c, n] of [['#ffffff', 1], ['#b86e4e', 1], ['#152835', 2], ['#058c9c', 1]]) assert.equal(piecesOf(m, c), n, `${c} at ${cols} knots`);
    // Each row of the inner triangle is at least as wide as the row above.
    const widths = Array.from({ length: m.rows }, (_, r) => m.cells.slice(r * cols, (r + 1) * cols).filter(v => v === id('#b86e4e')).length).filter(Boolean);
    assert.ok(widths.every((w, k) => !k || w >= widths[k - 1]), `${cols} knots: ${widths}`);
  }
});

test('a shape reaching the edge of the piece keeps its corner knot', () => {
  const m = makeKnotMap([shape('M0 0H40V38H0Z', '#eeeeee'), polygon('0,1.23 15.3,1.23 0,14.7', '#222222')], { area: { x: 0, y: 0, w: 40, h: 38 }, cols: 40 });
  assert.equal(m.cells[40], m.palette.indexOf('#222222') + 1);
});
