// Run with: node --test
const test = require('node:test');
const assert = require('node:assert');
require('../js/engine.js');
const { flattenPath, makeKnotMap } = globalThis.KnotEngine;
const { lookKey, listLooks, findTips } = globalThis.KnotStyles;
const shape = (d, fill, stroke = null, strokeWidth = 0) => ({ subpaths: flattenPath(d, [1, 0, 0, 1, 0, 0], 0.01), fill, stroke, strokeWidth, evenOdd: false });
const circle = (x, y, r) => `M${x - r} ${y}a${r} ${r} 0 1 1 ${2 * r} 0a${r} ${r} 0 1 1 ${-2 * r} 0Z`;
const draw = (shapes, styles, more) => makeKnotMap(shapes, { area: { x: 0, y: 0, w: 61, h: 61 }, cols: 61, styles, ...more });
const lengths = (m, v = 1) => Array.from({ length: m.rows }, (_, r) => m.cells.slice(r * m.cols, (r + 1) * m.cols).filter(c => v ? c === v : c).length).filter(Boolean);
// Two upright petals' worth of curve: pointed at top and bottom, bulging at the sides.
const petal = 'M30.5 10.5C44 22 44 39 30.5 50.5C17 39 17 22 30.5 10.5Z';

test('a one-knot diagonal can be corner to corner or a staircase', () => {
  const art = [shape('M10.5 50.5L50.5 10.5', null, '#000000', 1)], at = steps => draw(art, { outlines: { '#000000/1': { steps } } });
  const plain = lengths(at()), stairs = lengths(at('stairs'));
  assert.ok(plain.every(n => n === 1));
  assert.equal(stairs.filter(n => n === 2).length, plain.length - 1);
  assert.equal(stairs.length, plain.length);
});

test('a staircase outline has no corner-only steps and its shape does not grow', () => {
  const art = [shape(circle(30.5, 30.5, 14), '#ff0000', '#000000', 1)];
  const a = draw(art), b = draw(art, { outlines: { '#000000/1': { steps: 'stairs' } } });
  a.cells.forEach((v, i) => assert.equal(v > 0, b.cells[i] > 0));
  const line = b.palette.indexOf('#000000') + 1, on = i => b.cells[i] === line;
  for (let i = 0; i < b.cells.length - b.cols - 1; i++) {
    const [p, q, r, s] = [i, i + 1, i + b.cols, i + b.cols + 1].map(on);
    assert.ok(!(p && s && !q && !r) && !(q && r && !p && !s), `corner-only step at ${i}`);
  }
});

test('size variants: slim is smaller, full is larger, even count is even, and all stay symmetrical', () => {
  for (const r of [3, 4.2, 6.5, 9, 13]) for (const at of [30.5, 30.8, 31.1]) {
    const art = [shape(circle(at, at, r), '#ff0000')], key = lookKey(art[0]);
    const rows = size => lengths(draw(art, { looks: { [key]: { size } } }));
    const sum = a => a.reduce((x, y) => x + y, 0), standard = rows();
    assert.ok(sum(rows('slim')) < sum(standard), `slim, radius ${r}`);
    assert.ok(sum(rows('full')) > sum(standard), `full, radius ${r}`);
    assert.equal(standard.length % 2, 1);
    assert.ok(rows('even').every(n => n % 2 === 0) && rows('even').length % 2 === 0, `even, radius ${r}`);
    for (const size of ['slim', 'full', 'even']) assert.deepEqual(rows(size), rows(size).reverse());
  }
});

test('only real tips are found, under the same ids whatever the scale', () => {
  assert.equal(findTips([shape(circle(30, 30, 20), '#ff0000')]).length, 0);
  assert.equal(findTips([shape(petal, '#ff0000')]).length, 2);
  const star = 'M50 10L58 40L90 50L58 60L50 90L42 60L10 50L42 40Z';
  assert.equal(findTips([shape(star, '#ff0000')]).length, 4); // not the four inner corners
  const [look] = listLooks([shape(star, '#ff0000'), shape(star, '#ff0000')]);
  assert.equal(look.shapes, 2);
  assert.equal(look.tips, 8);
});

test('corner styles go from narrow to broad and leave the rest of the petal alone', () => {
  const art = [shape(petal, '#ff0000')], key = lookKey(art[0]);
  const near = corners => { const rows = lengths(draw(art, { looks: { [key]: { corners } } })); return { top: rows.slice(0, 4).reduce((a, b) => a + b), mid: rows[Math.floor(rows.length / 2)], end: rows[0], rows }; };
  const [drawn, pointed, smooth, wide] = [undefined, 'pointed', 'smooth', 'wide'].map(near);
  assert.equal(pointed.end, 1);
  assert.ok(pointed.top < smooth.top && smooth.top < wide.top, [pointed.top, smooth.top, wide.top].join());
  for (const p of [pointed, smooth, wide]) assert.equal(p.mid, drawn.mid);
});

test('one tip can be set by itself', () => {
  const art = [shape(petal, '#ff0000')], [a, b] = findTips(art).sort((p, q) => p.y - q.y);
  const plain = lengths(draw(art)), one = lengths(draw(art, { tips: { [a.id]: 'wide' } }));
  assert.notDeepEqual(one.slice(0, 5), plain.slice(0, 5));
  // The petal is no longer its own mirror image, so the far tip may gain or lose the one knot it just grazes.
  const far = rows => rows.slice(rows.length > plain.length ? -11 : -10).filter(n => n > 1);
  assert.deepEqual(far(one), far(plain));
  const back = lengths(draw(art, { looks: { [lookKey(art[0])]: { corners: 'wide' } }, tips: { [a.id]: 'drawn', [b.id]: 'drawn' } }));
  assert.deepEqual(back, plain);
});

test('a second-priority outline gives way to the filling, a first-priority one does not', () => {
  const art = [shape(circle(30.5, 30.5, 14), '#ff0000', '#000000', 0.4), shape(circle(30.5, 30.5, 25), null, '#0000ff', 0.4)];
  const first = draw(art), second = draw(art, { outlines: { '#000000/0.4': { priority: 2 } } });
  const count = (m, c) => m.counts[m.palette.indexOf(c) + 1];
  assert.ok(count(second, '#000000') < 0.5 * count(first, '#000000'));
  assert.ok(count(second, '#ff0000') > count(first, '#ff0000'));
  assert.equal(count(second, '#0000ff'), count(first, '#0000ff'));
});

test('without any style the map does not change', () => {
  const art = [shape(petal, '#ff0000', '#000000', 1.3), shape(circle(30.5, 30.5, 5), '#00ff00')];
  assert.deepEqual(draw(art, { looks: {}, outlines: {}, tips: {} }).cells, draw(art).cells);
});
