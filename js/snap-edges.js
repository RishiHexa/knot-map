/* Squares up edges that are almost, but not quite, level or upright.
 *
 * An edge that is off by a degree crosses from one row of knots to the next somewhere along its length and
 * shows a step there that nobody drew. Such an edge is turned until it is straight, before any knots are placed.
 * No DOM, so it also runs in Node. */
(function (root) {
  'use strict';
  const TILT = Math.tan(2 * Math.PI / 180); // anything steeper is a slope that was meant
  const DRIFT = 3;    // knots; an edge that wanders further than this over its length is left as drawn
  const LONG = 6;     // knots; shorter edges are too small to show a step
  const BEND = 0.35;  // knots; an edge that bows more than this is a curve
  const BESIDE = 4;   // knots; edges this close to each other are turned together
  const SAME = 0.1;   // knots; closer than this, two shapes share the edge

  /**
   * Nearly straight runs of points along axis u (0: level, 1: upright). A run is at slope 0 if it is straight already.
   * `aspect` turns a slope on the grid into the slope in the drawing, as knots need not be square.
   */
  function findEdges(line, u, aspect) {
    const { pts, closed } = line, v = 1 - u, n = pts.length / 2, count = closed ? n : n - 1, out = [];
    if (n < 2) return out;
    const way = k => { // 1 or -1 along the axis, 0 if the segment does not run along it
      const a = k % n, b = (k + 1) % n, du = pts[2 * b + u] - pts[2 * a + u], dv = pts[2 * b + v] - pts[2 * a + v];
      return du && Math.abs(dv) * aspect <= TILT * Math.abs(du) ? Math.sign(du) : 0;
    };
    let start = 0;
    if (closed) while (start < n && way(start) && way(start) === way((start + n - 1) % n)) start++;
    if (start === n) return out;
    for (let k = start; k < start + count;) {
      const dir = way(k);
      let end = k + 1;
      while (end < start + count && way(end) === dir) end++;
      if (dir) {
        const at = Array.from({ length: end - k + 1 }, (_, q) => (k + q) % n), a = at[0], b = at[at.length - 1];
        const u0 = pts[2 * a + u], v0 = pts[2 * a + v], length = Math.abs(pts[2 * b + u] - u0);
        const slope = (pts[2 * b + v] - v0) / (pts[2 * b + u] - u0), level = x => v0 + (x - u0) * slope;
        const bend = Math.max(...at.map(i => Math.abs(pts[2 * i + v] - level(pts[2 * i + u]))));
        out.push({ line, at, slope, level, length, bend, lo: Math.min(u0, pts[2 * b + u]), hi: Math.max(u0, pts[2 * b + u]) });
      }
      k = end;
    }
    // Two runs that meet end to end are the point of a sliver, and squaring one of them would flatten it.
    const ends = new Map();
    for (const e of out) for (const i of [e.at[0], e.at[e.at.length - 1]]) ends.set(i, (ends.get(i) || 0) + 1);
    return out.filter(e => ends.get(e.at[0]) === 1 && ends.get(e.at[e.at.length - 1]) === 1);
  }

  /** New places for the points of an edge turned level at v = `to`, or null if that would fold the shape over. */
  function turned({ line: { pts, closed }, at }, u, to) {
    const v = 1 - u, n = pts.length / 2, moves = at.map(i => [i, pts[2 * i + u]]);
    for (const [q, step] of [[0, -1], [at.length - 1, 1]]) {
      const i = at[q], j = closed ? (i + step + n) % n : i + step;
      if (j < 0 || j >= n) continue;
      const du = pts[2 * j + u] - pts[2 * i + u], dv = pts[2 * j + v] - pts[2 * i + v], move = to - pts[2 * i + v];
      if (move * dv > 0 && Math.abs(dv) <= Math.abs(move)) return null;
      // Slide the corner along the edge it joins, so that edge keeps its direction.
      if (Math.abs(dv) > 0.5 * Math.abs(du)) moves[q][1] += du / dv * move;
    }
    return moves;
  }

  /** lines: [{ pts: [x0, y0, x1, y1, ...], closed }] of the whole drawing, in knots. Returns squared up copies. */
  function snapEdges(lines, aspect = 1) {
    const out = lines.map(l => ({ ...l, pts: l.pts.slice() })), copy = new Map(lines.map((l, k) => [l, out[k]]));
    for (const u of [0, 1]) {
      const v = 1 - u, edges = lines.flatMap(l => findEdges(l, u, u ? 1 / aspect : aspect))
        .filter(e => e.slope && e.length >= 1 && e.bend <= BEND && Math.abs(e.slope) * e.length <= DRIFT).sort((a, b) => b.length - a.length);
      const done = new Set();
      for (const lead of edges) {
        if (lead.length < LONG) break;
        if (done.has(lead)) continue;
        // Everything alongside turns about the same place, so bands keep their width and shared edges stay shared.
        const pivot = (lead.lo + lead.hi) / 2;
        for (const e of edges) {
          if (done.has(e)) continue;
          const mid = (e.lo + e.hi) / 2, apart = Math.abs(e.level(mid) - lead.level(mid));
          const along = e === lead || (mid > lead.lo && mid < lead.hi && Math.abs(e.slope - lead.slope) < TILT / 4 && apart < (e.length < LONG ? SAME : BESIDE));
          if (!along) continue;
          done.add(e);
          const to = e.level(pivot), moves = turned(e, u, to), { pts } = copy.get(e.line);
          if (moves) for (const [i, x] of moves) { pts[2 * i + v] = to; pts[2 * i + u] += x - e.line.pts[2 * i + u]; }
        }
      }
    }
    return out;
  }

  root.KnotSnap = { snapEdges };
})(typeof globalThis !== 'undefined' ? globalThis : this);
