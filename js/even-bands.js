/* Gives the band between two straight-edged shapes, one inside the other, a width in whole knots.
 *
 * Rounded separately, the two sides of such a band step at different places. So the inner edge is laid a whole
 * number of knots from the outer one, counted down the columns, or along the rows where the edge is steep. Both
 * then step together, and the corners of the band are where the edges really meet.
 * No DOM, so it also runs in Node. */
(function (root) {
  'use strict';
  const WIDE = 3.6;     // knots; anything wider is a shape, not a band
  const SHARED = 0.1;   // knots; closer than this, the shapes share the edge
  const ANGLE = Math.sin(5 * Math.PI / 180); // edges further from parallel than this do not form a band
  const FOLLOWS = 0.7;  // share of the inner shape's edge that must run along another
  const FAR = 5;        // knots; no corner may move further than this

  /** The edges of a straight-edged shape as { x, y, ux, uy, length }, or null for anything curved. `side` is 1 if the inside is on the left of (ux, uy). */
  function edgesOf(lines) {
    if (lines.length !== 1) return null;
    const { pts } = lines[0], p = [];
    for (let i = 0; i < pts.length; i += 2) {
      const q = p[p.length - 1];
      if (!q || Math.hypot(pts[i] - q[0], pts[i + 1] - q[1]) > 1e-6) p.push([pts[i], pts[i + 1]]);
    }
    if (p.length > 1 && Math.hypot(p[0][0] - p[p.length - 1][0], p[0][1] - p[p.length - 1][1]) <= 1e-6) p.pop();
    if (p.length < 3) return null;
    let area = 0, all = 0, gentle = 0;
    const edges = p.map(([x, y], k) => {
      const [X, Y] = p[(k + 1) % p.length], length = Math.hypot(X - x, Y - y);
      area += x * Y - X * y;
      return { x, y, ux: (X - x) / length, uy: (Y - y) / length, length };
    });
    edges.forEach((e, k) => {
      const f = edges[(k + 1) % edges.length], turn = Math.abs(Math.atan2(e.ux * f.uy - e.uy * f.ux, e.ux * f.ux + e.uy * f.uy));
      all += turn;
      if (turn < 0.45) gentle += turn;
    });
    if (gentle > 0.2 * all) return null;
    for (const e of edges) e.side = Math.sign(area);
    return edges;
  }

  /** How far inside edge `b` edge `a` runs, or Infinity if it does not run along it. */
  function gapTo(a, b) {
    if (Math.abs(a.ux * b.uy - a.uy * b.ux) > ANGLE) return Infinity;
    const same = a.ux * b.ux + a.uy * b.uy > 0;
    if ((same ? a.side : -a.side) !== b.side) return Infinity; // they face each other: neighbours, not a band
    const from = (a.x - b.x) * b.ux + (a.y - b.y) * b.uy, to = from + (same ? a.length : -a.length);
    if (Math.min(b.length, Math.max(from, to)) - Math.max(0, Math.min(from, to)) < 0.5 * a.length) return Infinity;
    const mx = a.x + a.ux * a.length / 2 - b.x, my = a.y + a.uy * a.length / 2 - b.y, gap = b.side * (b.ux * my - b.uy * mx);
    return gap > -SHARED && gap < WIDE ? Math.max(0, gap) : Infinity;
  }

  /** Corners of the shape whose edges lie on these lines, or null if they no longer make one. */
  function cornersOf(edges) {
    let left = edges.slice();
    while (left.length > 2) {
      const n = left.length, p = left.map((b, k) => { // where edge k starts
        const a = left[(k + n - 1) % n], A = a.to || a, B = b.to || b, cross = A.ux * B.uy - A.uy * B.ux;
        if (Math.abs(cross) < 0.02) { const t = (b.x - B.x) * B.ux + (b.y - B.y) * B.uy; return [B.x + t * B.ux, B.y + t * B.uy]; }
        const t = ((B.x - A.x) * B.uy - (B.y - A.y) * B.ux) / cross;
        return [A.x + t * A.ux, A.y + t * A.uy];
      });
      const back = left.map((e, k) => (p[(k + 1) % n][0] - p[k][0]) * e.ux + (p[(k + 1) % n][1] - p[k][1]) * e.uy);
      const worst = back.indexOf(Math.min(...back));
      if (back[worst] > 1e-6) return left.every((e, k) => Math.hypot(p[k][0] - e.x, p[k][1] - e.y) <= FAR) ? p : null;
      left = left.filter((_, k) => k !== worst); // the edges beside it now meet before it starts
    }
    return null;
  }

  /**
   * shapes: [{ lines: [{ pts, closed }], fill, stroke }] from bottom to top, in knots. Returns for each shape null,
   * or { lines, base }: its new lines, and the number of the shape it lies in.
   */
  function evenBands(shapes) {
    const all = shapes.map(s => s.fill && !s.stroke ? edgesOf(s.lines) : null), found = [];
    all.forEach((edges, k) => {
      if (!edges) return;
      let along = 0, whole = 0;
      const hits = [];
      for (const e of edges) {
        let best = null;
        for (let b = 0; b < k; b++) for (const o of all[b] || []) {
          const gap = gapTo(e, o);
          if (gap < Infinity && (!best || gap <= best.gap)) best = { e, o, gap, base: b };
        }
        whole += e.length;
        if (best) { along += e.length; hits.push(best); }
      }
      // Edges shared with the ground alone, such as the sides of a stripe across it, do not make a band.
      if (along >= FOLLOWS * whole && hits.some(h => h.gap >= SHARED && shapes[h.base].fill !== shapes[k].fill)) found.push({ k, edges, hits });
    });
    // Bands of one colour and about the same width look like the same line, so they get one width between them.
    const left = new Set(found.flatMap(f => f.hits).filter(h => h.gap >= SHARED));
    while (left.size) {
      const like = h => [...left].filter(o => shapes[o.base].fill === shapes[h.base].fill && Math.max(o.gap, h.gap) < 1.35 * Math.min(o.gap, h.gap));
      const group = [...left].map(like).sort((a, b) => b.length - a.length)[0].sort((a, b) => a.gap - b.gap);
      let half = group.reduce((sum, h) => sum + h.e.length, 0) / 2;
      const mid = group.find(h => (half -= h.e.length) <= 0) || group[group.length - 1];
      for (const h of group) { h.knots = Math.max(1, Math.round(mid.gap)); left.delete(h); }
    }
    const out = shapes.map(() => null);
    for (const { k, edges, hits } of found) {
      for (const { e, o, knots = 0 } of hits) {
        const l = o.to || o, flat = Math.abs(l.ux) >= Math.abs(l.uy);
        const inward = o.side * (flat ? Math.sign(l.ux) : -Math.sign(l.uy)) * knots;
        const same = e.ux * o.ux + e.uy * o.uy > 0 ? 1 : -1;
        e.to = { x: l.x + (flat ? 0 : inward), y: l.y + (flat ? inward : 0), ux: l.ux * same, uy: l.uy * same };
      }
      const p = cornersOf(edges);
      if (!p) { for (const e of edges) delete e.to; continue; }
      const weight = new Map();
      for (const h of hits) if (h.gap >= SHARED) weight.set(h.base, (weight.get(h.base) || 0) + h.e.length);
      out[k] = { lines: [{ closed: shapes[k].lines[0].closed, pts: p.flat() }], base: [...weight].sort((a, b) => b[1] - a[1])[0][0] };
    }
    return out;
  }

  root.KnotBands = { evenBands, isStraight: lines => edgesOf(lines) !== null };
})(typeof globalThis !== 'undefined' ? globalThis : this);
