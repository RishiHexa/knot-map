/* Knot engine: pure geometry in, knot grid out. No DOM, so it also runs in Node.
 *
 * A shape is { subpaths: [{ pts: [x0,y0,x1,y1,...], closed }], fill, stroke, strokeWidth, evenOdd }
 * with coordinates in artwork units and colours as '#rrggbb' (or null).
 */
(function (root) {
  'use strict';
  if (!root.KnotLines && typeof require === 'function') require('./even-lines.js'); // Node; the page loads it itself
  if (!root.KnotSnap && typeof require === 'function') require('./snap-edges.js');
  if (!root.KnotBands && typeof require === 'function') require('./even-bands.js');
  if (!root.KnotStyles && typeof require === 'function') require('./styles.js');

  // ---------- path data -> polylines ----------

  const ARGS = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
  const NUM = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;

  function parsePath(d) {
    const out = [];
    let i = 0, cmd = null;
    const skip = () => { while (i < d.length && /[\s,]/.test(d[i])) i++; };
    const num = () => {
      skip();
      NUM.lastIndex = i;
      const m = NUM.exec(d);
      if (!m) return NaN;
      i = NUM.lastIndex;
      return +m[0];
    };
    // Arc flags may be packed together ("01.5"), so they are read one character at a time.
    const flag = () => { skip(); const c = d[i++]; return c === '1' ? 1 : c === '0' ? 0 : NaN; };
    for (;;) {
      skip();
      if (i >= d.length) break;
      if (/[a-z]/i.test(d[i])) cmd = d[i++];
      else if (!cmd || /z/i.test(cmd)) break;
      const n = ARGS[cmd.toUpperCase()];
      if (n === undefined) break;
      const a = [];
      for (let k = 0; k < n; k++) a.push(n === 7 && (k === 3 || k === 4) ? flag() : num());
      if (a.some(Number.isNaN)) break; // per spec: render up to the error
      out.push([cmd, a]);
      if (cmd === 'M') cmd = 'L';
      if (cmd === 'm') cmd = 'l';
    }
    return out;
  }

  /** Flatten path data through matrix m ([a,b,c,d,e,f]) into polylines. */
  function flattenPath(d, m, tol) {
    const subpaths = [];
    let cur = null, x = 0, y = 0, sx = 0, sy = 0, px = 0, py = 0, prev = '';
    const put = (X, Y) => cur.pts.push(m[0] * X + m[2] * Y + m[4], m[1] * X + m[3] * Y + m[5]);
    const begin = () => { if (!cur) { cur = { pts: [], closed: false }; subpaths.push(cur); put(x, y); } };
    const scale = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1;
    const cubic = (x1, y1, x2, y2, x3, y3) => {
      const dev = scale * Math.max(
        Math.hypot(x - 2 * x1 + x2, y - 2 * y1 + y2), Math.hypot(x1 - 2 * x2 + x3, y1 - 2 * y2 + y3));
      const n = Math.min(128, Math.max(1, Math.ceil(Math.sqrt(0.75 * dev / tol))));
      for (let i = 1; i <= n; i++) {
        const t = i / n, u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, e = t * t * t;
        put(a * x + b * x1 + c * x2 + e * x3, a * y + b * y1 + c * y2 + e * y3);
      }
      x = x3; y = y3;
    };
    for (const [cmd, a] of parsePath(d)) {
      const C = cmd.toUpperCase(), rel = cmd !== C, ox = rel ? x : 0, oy = rel ? y : 0;
      if (C === 'M') { x = sx = a[0] + ox; y = sy = a[1] + oy; cur = null; }
      else if (C === 'Z') { if (cur) cur.closed = true; x = sx; y = sy; cur = null; }
      else {
        begin();
        if (C === 'L') { x = a[0] + ox; y = a[1] + oy; put(x, y); }
        else if (C === 'H') { x = a[0] + ox; put(x, y); }
        else if (C === 'V') { y = a[0] + oy; put(x, y); }
        else if (C === 'C' || C === 'S') {
          const s = C === 'S';
          const x1 = s ? (/[CS]/.test(prev) ? 2 * x - px : x) : a[0] + ox;
          const y1 = s ? (/[CS]/.test(prev) ? 2 * y - py : y) : a[1] + oy;
          const o = s ? 0 : 2;
          px = a[o] + ox; py = a[o + 1] + oy;
          cubic(x1, y1, px, py, a[o + 2] + ox, a[o + 3] + oy);
        } else if (C === 'Q' || C === 'T') {
          const t = C === 'T';
          px = t ? (/[QT]/.test(prev) ? 2 * x - px : x) : a[0] + ox;
          py = t ? (/[QT]/.test(prev) ? 2 * y - py : y) : a[1] + oy;
          const ex = a[t ? 0 : 2] + ox, ey = a[t ? 1 : 3] + oy;
          cubic(x + 2 / 3 * (px - x), y + 2 / 3 * (py - y), ex + 2 / 3 * (px - ex), ey + 2 / 3 * (py - ey), ex, ey);
        } else if (C === 'A') {
          const ex = a[5] + ox, ey = a[6] + oy;
          arc(x, y, a[0], a[1], a[2], a[3], a[4], ex, ey, put);
          x = ex; y = ey;
        }
      }
      prev = C;
    }
    for (const s of subpaths) {
      const p = s.pts, n = p.length;
      if (n >= 6 && Math.hypot(p[0] - p[n - 2], p[1] - p[n - 1]) < tol) s.closed = true;
    }
    return subpaths.filter(s => s.pts.length >= 4);
  }

  function arc(x0, y0, rx, ry, deg, large, sweep, x1, y1, put) {
    rx = Math.abs(rx); ry = Math.abs(ry);
    if (!rx || !ry) return put(x1, y1);
    if (x0 === x1 && y0 === y1) return;
    const p = deg * Math.PI / 180, cp = Math.cos(p), sp = Math.sin(p);
    const dx = (x0 - x1) / 2, dy = (y0 - y1) / 2;
    const a = cp * dx + sp * dy, b = -sp * dx + cp * dy;
    const l = (a / rx) ** 2 + (b / ry) ** 2;
    if (l > 1) { rx *= Math.sqrt(l); ry *= Math.sqrt(l); }
    const q = (rx * b) ** 2 + (ry * a) ** 2;
    const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, ((rx * ry) ** 2 - q) / q));
    const u = k * rx * b / ry, v = -k * ry * a / rx;
    const cx = cp * u - sp * v + (x0 + x1) / 2, cy = sp * u + cp * v + (y0 + y1) / 2;
    const t0 = Math.atan2((b - v) / ry, (a - u) / rx);
    let dt = Math.atan2((-b - v) / ry, (-a - u) / rx) - t0;
    if (sweep && dt < 0) dt += 2 * Math.PI;
    if (!sweep && dt > 0) dt -= 2 * Math.PI;
    const n = Math.max(2, Math.ceil(Math.abs(dt) / (Math.PI / 64)));
    for (let i = 1; i < n; i++) {
      const t = t0 + dt * i / n, X = rx * Math.cos(t), Y = ry * Math.sin(t);
      put(cp * X - sp * Y + cx, sp * X + cp * Y + cy);
    }
    put(x1, y1);
  }

  // ---------- resolving shapes and outlines ----------

  const geometryKey = s => s.subpaths
    .map(p => p.closed + ':' + Array.from(p.pts, v => v.toFixed(2)).join(',')).join('|');

  /** Join an outline and a fill that were exported as two stacked copies of one path. */
  function resolveShapes(shapes) {
    const out = [];
    let lastKey = null;
    for (const s of shapes) {
      const key = geometryKey(s), top = out[out.length - 1];
      if (top && key === lastKey) {
        if (top.fill && !top.stroke && !s.fill && s.stroke) { // fill, then outline on top
          top.stroke = s.stroke; top.strokeWidth = s.strokeWidth;
          continue;
        }
        if (top.fill === s.fill && top.stroke === s.stroke && top.strokeWidth === s.strokeWidth) continue;
      }
      out.push({ ...s });
      lastKey = key;
    }
    return out;
  }

  const outlineKey = s => s.stroke + '/' + (+s.strokeWidth.toFixed(2));

  /** Distinct outlines, i.e. each colour + width pair used in the drawing. */
  function listOutlines(shapes) {
    const map = new Map();
    for (const s of shapes) {
      if (!s.stroke) continue;
      const key = outlineKey(s);
      if (!map.has(key)) map.set(key, { key, color: s.stroke, width: +s.strokeWidth.toFixed(2), shapes: 0 });
      map.get(key).shapes++;
    }
    return [...map.values()].sort((a, b) => b.width - a.width);
  }

  function artworkBounds(shapes) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const s of shapes) {
      const w = s.stroke ? s.strokeWidth / 2 : 0;
      for (const { pts } of s.subpaths) for (let i = 0; i < pts.length; i += 2) {
        x0 = Math.min(x0, pts[i] - w); x1 = Math.max(x1, pts[i] + w);
        y0 = Math.min(y0, pts[i + 1] - w); y1 = Math.max(y1, pts[i + 1] + w);
      }
    }
    return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
  }

  // ---------- one shape -> cells ----------

  /** Does the segment pass through the unit cell at (c, r)? */
  function touches(ax, ay, bx, by, c, r) {
    let t0 = 0, t1 = 1;
    const dx = bx - ax, dy = by - ay;
    for (const [p, q] of [[-dx, ax - c], [dx, c + 1 - ax], [-dy, ay - r], [dy, r + 1 - ay]]) {
      if (p === 0) { if (q < 0) return false; }
      else if (p < 0) t0 = Math.max(t0, q / p);
      else t1 = Math.min(t1, q / p);
    }
    return t0 <= t1;
  }

  // Neighbours clockwise from east.
  const DX = [1, 1, 0, -1, -1, -1, 0, 1], DY = [0, 1, 1, 1, 0, -1, -1, -1];

  /**
   * Remove cells from `mask`, worst first, as long as no line breaks and no line end is eaten.
   * `cells` must be sorted so that the cells we least want to keep come first.
   */
  function thin(mask, W, H, cells) {
    const on = (c, r) => c >= 0 && r >= 0 && c < W && r < H && mask[r * W + c] ? 1 : 0;
    const n = new Uint8Array(8);
    for (let changed = true; changed;) {
      changed = false;
      const rest = [];
      for (const i of cells) {
        const c = i % W, r = (i - c) / W;
        let count = 0, crossings = 0, pair = false;
        for (let k = 0; k < 8; k++) count += n[k] = on(c + DX[k], r + DY[k]);
        for (let k = 0; k < 8; k += 2) {
          if (!n[k] && (n[k + 1] || n[(k + 2) % 8])) crossings++;
        }
        // A line end touches one knot, or two side by side when the line was still double there.
        for (let k = 0; k < 8 && count === 2; k++) pair ||= n[k] && n[(k + 1) % 8];
        if (count > 1 && !pair && crossings === 1) { mask[i] = 0; changed = true; } else rest.push(i);
      }
      cells = rest;
    }
  }

  // A curve that just grazes the next row leaves a short step standing on two longer ones.
  // Steps of up to this many knots are lowered; longer ones are part of the curve.
  const MAX_BUMP = 3;

  /** Visit every cell in each of the four directions: `up` points away from the shape, `side` along it. */
  function eachEdge(W, H, visit) {
    const m = 2 * MAX_BUMP + 1; // the window is padded, so reads stay inside the array
    for (const [up, side] of [[-W, 1], [W, 1], [-1, W], [1, W]]) {
      for (let r = 1; r < H - 1; r++) for (let c = 1; c < W - 1; c++) {
        const along = side === 1 ? c : r, end = side === 1 ? W : H;
        visit(r * W + c, up, side, Math.min(m, along), Math.min(m, end - 1 - along));
      }
    }
  }

  /** Lower short steps on the outer and inner edges of a thick outline. */
  function flattenBumps(cells, W, H, edges = [[2, 0], [1, 2]]) {
    for (const [level, under] of edges) { // outline standing in empty, then fill standing in outline
      eachEdge(W, H, (i, up, side, before, after) => {
        if (cells[i] !== level || cells[i - side] !== under || cells[i + up] !== under) return;
        let n = 1;
        while (n <= MAX_BUMP && cells[i + n * side] === level) n++;
        const arm = Math.max(2, n);
        if (n > MAX_BUMP || before < arm || after < n - 1 + arm) return;
        for (let k = -arm; k < n + arm; k++) {
          const j = i + k * side, step = k >= 0 && k < n;
          if (cells[j - up] !== level || cells[j] !== (step ? level : under) || (step && cells[j + up] !== under)) return;
        }
        if (cells[i + up - side] !== under || cells[i + up + n * side] !== under) return; // a line leads off it
        for (let k = 0; k < n; k++) cells[i + k * side] = under;
      });
    }
  }

  /** The same for a one-knot line, plus a straight run through places where two lines join. */
  function straightenLine(cells, touched, W, H) {
    const on = j => cells[j] === 2;
    eachEdge(W, H, (i, up, side, before, after) => {
      if (!on(i) || on(i - side) || on(i - up) || !on(i - side - up)) return;
      let n = 1;
      while (n <= MAX_BUMP && on(i + n * side)) n++;
      if (n > MAX_BUMP || before < n + 1 || after < 2 * n || !on(i + n * side - up)) return;
      let joins = false;
      for (let k = 0; k < n; k++) if (on(i + k * side - up)) return;
      for (let k = -1; k <= n; k++) joins ||= on(i + k * side + up);
      const arm = Math.max(2, n);
      let left = 1, right = 1;
      while (left < arm && on(i - (left + 1) * side - up)) left++;
      while (right < arm && on(i + (n + right) * side - up)) right++;
      const flat = left >= arm && right >= arm;
      const passes = n === 1 && touched[i - up] && (left >= arm || right >= arm);
      if (!flat && !passes) return;
      if (joins && n > 2) return;
      for (let k = 0; k < n; k++) {
        cells[i + k * side - up] = 2;
        if (!joins) cells[i + k * side] = 0; // at a join the knot stays, to hold the other line
      }
    });
  }

  /** Points where a path really turns a corner, as opposed to following a curve. */
  function sharpCorners(lines) {
    const out = [];
    for (const { pts, closed } of lines) {
      const p = [];
      for (let i = 0; i < pts.length; i += 2) {
        const q = p[p.length - 1];
        if (!q || Math.hypot(pts[i] - q[0], pts[i + 1] - q[1]) > 1e-6) p.push([pts[i], pts[i + 1]]);
      }
      if (closed && p.length > 1 && Math.hypot(p[0][0] - p[p.length - 1][0], p[0][1] - p[p.length - 1][1]) <= 1e-6) p.pop();
      for (let k = closed ? 0 : 1; k < p.length - (closed ? 0 : 1); k++) {
        const a = p[(k + p.length - 1) % p.length], b = p[k], c = p[(k + 1) % p.length];
        const ux = b[0] - a[0], uy = b[1] - a[1], vx = c[0] - b[0], vy = c[1] - b[1];
        const turn = Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy));
        if (turn <= Math.PI / 4) continue;
        const ul = Math.hypot(ux, uy), vl = Math.hypot(vx, vy);
        out.push({ x: b[0], y: b[1], ux: ux / ul, uy: uy / ul, vx: vx / vl, vy: vy / vl, turn });
      }
    }
    return out;
  }

  /** Extend a thick outline to a point at sharp corners, as SVG does unless told otherwise. */
  function squareJoins(cells, W, H, corners, c0, r0, half) {
    for (const { x, y, ux, uy, vx, vy, turn } of corners) {
      const reach = half / Math.cos(turn / 2);
      if (reach > 4 * half) continue; // SVG's own limit: very sharp points are cut off
      const out = ux * vy - uy * vx > 0 ? 1 : -1; // which side of the path is the outer one
      for (let r = Math.max(0, Math.floor(y - reach) - r0); r <= Math.min(H - 1, Math.floor(y + reach) - r0); r++) {
        for (let c = Math.max(0, Math.floor(x - reach) - c0); c <= Math.min(W - 1, Math.floor(x + reach) - c0); c++) {
          const px = c + c0 + 0.5 - x, py = r + r0 + 0.5 - y;
          if (px * ux + py * uy >= 0 && px * vx + py * vy <= 0
            && out * (px * uy - py * ux) < half && out * (px * vy - py * vx) < half) cells[r * W + c] = 2;
        }
      }
    }
  }

  /** Round off right-angle knots on curves, and square them up where the drawing has a real corner. */
  function shapeCorners(cells, W, H, corners, c0, r0) {
    const on = i => cells[i] === 2;
    for (let r = 1; r < H - 1; r++) for (let c = 1; c < W - 1; c++) {
      const i = r * W + c;
      if (!on(i)) continue;
      let count = 0;
      for (let k = 0; k < 8; k++) count += on(i + DY[k] * W + DX[k]);
      if (count === 2 && on(i - 1) !== on(i + 1) && on(i - W) !== on(i + W)) cells[i] = 0;
    }
    for (const { x, y } of corners) {
      const i = (Math.floor(y) - r0) * W + Math.floor(x) - c0;
      if (!on(i) && on(i - 1) !== on(i + 1) && on(i - W) !== on(i + W)) cells[i] = 2;
    }
  }

  /** Near misses that hang off the end of a corner, up to three knots of them, only make it look bent. */
  function dropTips(cells, inside, W, extra) {
    const seen = new Set();
    for (const s of extra) {
      if (!cells[s] || seen.has(s)) continue;
      const part = [s], solid = new Set();
      seen.add(s);
      for (const i of part) for (let k = 0; k < 8; k++) {
        const j = i + DY[k] * W + DX[k];
        if (!cells[j]) continue;
        if (inside[j]) solid.add(j); else if (!seen.has(j)) { seen.add(j); part.push(j); }
      }
      if (!solid.size || part.length > 3) continue;
      const [first] = solid, joined = [first], left = new Set(solid); // more than one group: it is a link
      left.delete(first);
      for (const i of joined) for (let k = 0; k < 8; k++) { const j = i + DY[k] * W + DX[k]; if (left.delete(j)) joined.push(j); }
      if (!left.size) for (const i of part) cells[i] = 0;
    }
  }

  /**
   * Rasterise one shape. `lines` are polylines in grid coordinates (1 unit = 1 knot).
   * Returns a local window { c0, r0, W, H, cells } where a cell is 0 empty, 1 fill, 2 outline.
   */
  function rasterShape(lines, { fill, evenOdd, knots, squareCorners = true, trimTips = false }) {
    // A line lying exactly on a grid line belongs equally to the knots on both sides. Moving
    // everything by a thousandth of a knot settles that the same way along its whole length.
    lines = lines.map(l => ({ ...l, pts: l.pts.map(v => v + 1e-3) }));
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const { pts } of lines) for (let i = 0; i < pts.length; i += 2) {
      x0 = Math.min(x0, pts[i]); x1 = Math.max(x1, pts[i]);
      y0 = Math.min(y0, pts[i + 1]); y1 = Math.max(y1, pts[i + 1]);
    }
    const reach = Math.max(1, knots / 2), pad = Math.ceil(squareCorners && knots > 1 ? 2 * knots : reach) + 1;
    const c0 = Math.floor(x0) - pad, r0 = Math.floor(y0) - pad;
    const W = Math.floor(x1) + pad + 1 - c0, H = Math.floor(y1) + pad + 1 - r0, N = W * H;
    const dist = new Float32Array(N).fill(Infinity), touched = new Uint8Array(N), inside = new Uint8Array(N);
    const ink = knots === 1 ? new Int32Array(N) : null, FULL = (1 << 25) - 1;
    const rows = Array.from({ length: H }, () => []);

    const segment = (ax, ay, bx, by) => {
      const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
      const ca = Math.max(0, Math.floor(Math.min(ax, bx) - reach)), cb = Math.min(W - 1, Math.floor(Math.max(ax, bx) + reach));
      const ra = Math.max(0, Math.floor(Math.min(ay, by) - reach)), rb = Math.min(H - 1, Math.floor(Math.max(ay, by) + reach));
      for (let r = ra; r <= rb; r++) for (let c = ca; c <= cb; c++) {
        const i = r * W + c, qx = c + 0.5 - ax, qy = r + 0.5 - ay;
        const t = len2 ? Math.min(1, Math.max(0, (qx * dx + qy * dy) / len2)) : 0;
        const d = Math.hypot(qx - t * dx, qy - t * dy);
        if (d < dist[i]) dist[i] = d;
        if (!touched[i] && d < 0.7072 && touches(ax, ay, bx, by, c, r)) touched[i] = 1;
        if (ink && d < 1.1 && ink[i] !== FULL) {
          // Sample the cell at 5 x 5 points and mark those under a one-knot-wide stroke.
          for (let k = 0; k < 25; k++) {
            const sx = qx + (k % 5 - 2) / 5, sy = qy + ((k / 5 | 0) - 2) / 5;
            const u = len2 ? Math.min(1, Math.max(0, (sx * dx + sy * dy) / len2)) : 0;
            if ((sx - u * dx) ** 2 + (sy - u * dy) ** 2 < 0.25) ink[i] |= 1 << k;
          }
        }
      }
    };
    for (const { pts, closed } of lines) {
      const n = pts.length / 2;
      for (let k = 0; k < n; k++) {
        const j = (k + 1) % n;
        const ax = pts[2 * k] - c0, ay = pts[2 * k + 1] - r0;
        const bx = pts[2 * j] - c0, by = pts[2 * j + 1] - r0;
        if (j || closed || !knots) {
          // Short pieces keep the search window of a long diagonal small.
          const parts = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 8));
          for (let p = 0; p < parts; p++) {
            segment(ax + (bx - ax) * p / parts, ay + (by - ay) * p / parts,
              ax + (bx - ax) * (p + 1) / parts, ay + (by - ay) * (p + 1) / parts);
          }
        }
        if (fill && ay !== by) { // crossings with each row's centre line
          const lo = Math.ceil(Math.min(ay, by) - 0.5), hi = Math.ceil(Math.max(ay, by) - 0.5);
          for (let r = lo; r < hi; r++) rows[r].push([ax + (r + 0.5 - ay) * (bx - ax) / (by - ay), by > ay ? 1 : -1]);
        }
      }
    }
    if (fill) rows.forEach((xs, r) => {
      xs.sort((a, b) => a[0] - b[0]);
      let wind = 0;
      for (let k = 0; k + 1 < xs.length; k++) {
        wind += evenOdd ? 1 : xs[k][1];
        if (evenOdd ? wind % 2 : wind) {
          for (let c = Math.ceil(xs[k][0] - 0.5); c < xs[k + 1][0] - 0.5; c++) inside[r * W + c] = 1;
        }
      }
    });

    const cells = new Uint8Array(N);
    if (!knots) {
      // Fill only: cells whose centre is inside, plus near misses where the shape
      // would otherwise break up or disappear.
      const extra = [];
      for (let i = 0; i < N; i++) {
        if (inside[i]) cells[i] = 1;
        else if (touched[i] && dist[i] <= 0.5) { cells[i] = 1; extra.push(i); }
      }
      extra.sort((a, b) => dist[b] - dist[a]);
      thin(cells, W, H, extra);
      // A single near miss beside the solid part is a nub, not a thin part of the shape.
      const nubs = extra.filter(i => {
        let solid = 0, more = 0, parts = 0;
        const near = k => i + DY[k % 8] * W + DX[k % 8];
        for (let k = 0; k < 8; k++) if (cells[near(k)]) { if (inside[near(k)]) solid++; else more++; }
        for (let k = 0; k < 8; k += 2) if (!cells[near(k)] && (cells[near(k + 1)] || cells[near(k + 2)])) parts++;
        return cells[i] && solid && !more && parts === 1; // two parts: it is the link between them
      });
      for (const i of nubs) cells[i] = 0;
      if (trimTips) dropTips(cells, inside, W, extra);
      flattenBumps(cells, W, H, [[1, 0]]);
      return { c0, r0, W, H, cells };
    }

    if (knots === 1) {
      // Every cell the path crosses, thinned to a single unbroken line. Cells holding the
      // least ink go first, so two sides of a narrow notch merge into one line down its middle.
      const line = [];
      for (let i = 0; i < N; i++) if (touched[i]) { cells[i] = 2; line.push(i); }
      const bits = v => { let n = 0; for (; v; v &= v - 1) n++; return n; };
      const amount = new Map(line.map(i => [i, bits(ink[i])]));
      line.sort((a, b) => amount.get(a) - amount.get(b) || dist[b] - dist[a]);
      thin(cells, W, H, line);
      straightenLine(cells, touched, W, H);
      shapeCorners(cells, W, H, sharpCorners(lines), c0, r0);
    } else {
      // Exactly `knots` in every column, or in every row where the path runs mostly up and down.
      const half = knots / 2, corners = sharpCorners(lines);
      for (const { pts, closed } of lines) {
        for (const i of root.KnotLines.strokePath({ pts: pts.map((v, k) => v - (k % 2 ? r0 : c0)), closed }, knots, W, H)) cells[i] = 2;
      }
      for (let i = 0; i < N && corners.length; i++) {
        if (cells[i] || dist[i] >= half) continue;
        const x = i % W + c0 + 0.5, y = Math.floor(i / W) + r0 + 0.5;
        if (corners.some(p => Math.hypot(p.x - x, p.y - y) < half)) cells[i] = 2;
      }
      if (squareCorners) squareJoins(cells, W, H, corners, c0, r0, half);
    }
    if (!fill) return { c0, r0, W, H, cells };

    if (!lines.every(l => l.closed)) {
      for (let i = 0; i < N; i++) if (!cells[i] && inside[i]) cells[i] = 1;
      return { c0, r0, W, H, cells };
    }
    // The outline is closed, so it cuts the window into regions. Each region is all fill or
    // all empty: no fill can leak past the outline and no pinholes are left behind it.
    const seen = new Uint8Array(N);
    for (let s = 0; s < N; s++) {
      if (cells[s] || seen[s]) continue;
      const region = [s];
      seen[s] = 1;
      let votes = 0;
      for (let k = 0; k < region.length; k++) {
        const i = region[k], c = i % W;
        votes += inside[i];
        for (const j of [c ? i - 1 : -1, c < W - 1 ? i + 1 : -1, i - W, i + W]) {
          if (j >= 0 && j < N && !cells[j] && !seen[j]) { seen[j] = 1; region.push(j); }
        }
      }
      if (votes * 2 > region.length) for (const i of region) cells[i] = 1;
    }
    if (knots > 1) flattenBumps(cells, W, H);
    return { c0, r0, W, H, cells };
  }

  // ---------- symmetry ----------
  // A motif whose centre falls anywhere within a knot comes out lopsided, however good the
  // rounding. So, as a designer would, centre it on a knot, draw one side and mirror it.

  const NEAR = 0.35; // knots; differences below this cannot be woven

  /** Is the shape its own mirror image? map(x, y) gives the mirrored point. */
  function mirrors(item, map) {
    const tol = Math.min(NEAR, 0.05 + 0.04 * Math.max(item.w, item.h));
    for (const { pts } of item.lines) {
      const n = pts.length / 2, step = Math.max(1, Math.floor(n / 48));
      for (let k = 0; k < n; k += step) {
        const [x, y] = map(pts[2 * k], pts[2 * k + 1]);
        const close = item.lines.some(({ pts: q, closed }) => {
          for (let i = 0, m = q.length / 2; i < (closed ? m : m - 1); i++) {
            const j = (i + 1) % m, ax = q[2 * i], ay = q[2 * i + 1], dx = q[2 * j] - ax, dy = q[2 * j + 1] - ay;
            const len2 = dx * dx + dy * dy, t = len2 ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / len2)) : 0;
            if ((x - ax - t * dx) ** 2 + (y - ay - t * dy) ** 2 <= tol * tol) return true;
          }
          return false;
        });
        if (!close) return false;
      }
    }
    return true;
  }

  /** Measure a shape in grid coordinates and find its symmetries. */
  function describe(shape, lines) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, area = 0;
    for (const { pts } of lines) for (let i = 0, n = pts.length; i < n; i += 2) {
      const x = pts[i], y = pts[i + 1], j = (i + 2) % n;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      area += (x * pts[j + 1] - pts[j] * y) / 2;
    }
    const item = { shape, lines, x: (x0 + x1) / 2, y: (y0 + y1) / 2, w: x1 - x0, h: y1 - y0, dx: 0, dy: 0, flipX: false, flipY: false };
    const { x, y } = item;
    // Straight-edged boxes are left where they are: moving one would open a gap beside its neighbour.
    const box = Math.abs(area) > 0.97 * item.w * item.h;
    item.evenX = !box && mirrors(item, (a, b) => [2 * x - a, b]);
    item.evenY = !box && mirrors(item, (a, b) => [a, 2 * y - b]);
    item.evenXY = item.evenX && item.evenY && Math.abs(item.w - item.h) < NEAR && mirrors(item, (a, b) => [x + b - y, y + a - x]);
    item.round = item.evenXY && lines.length === 1 && Math.abs(Math.abs(area) / (item.w * item.h) - Math.PI / 4) < 0.03;
    return item;
  }

  const DIP = 2.5; // knots; a dip between two lobes needs about this depth to be seen

  /**
   * A scalloped border whose dips are too shallow for the grid comes out as a plain polygon. Deepen
   * them, as a designer would. The lobes stay where they are, so the border does not change size.
   * Only an evenly scalloped shape qualifies: at least four dips, all alike.
   */
  function deepenDips(item) {
    if (item.lines.length !== 1 || !item.lines[0].closed || !item.evenX || !item.evenY) return;
    const { pts } = item.lines[0], n = pts.length / 2, X = k => pts[2 * k], Y = k => pts[2 * k + 1];
    const turn = (a, b, c) => (X(b) - X(a)) * (Y(c) - Y(a)) - (Y(b) - Y(a)) * (X(c) - X(a));
    // The outer corners (convex hull), in path order. Between two of them the path dips inwards.
    const sorted = Array.from({ length: n }, (_, k) => k).sort((a, b) => X(a) - X(b) || Y(a) - Y(b));
    const half = list => {
      const h = [];
      for (const k of list) { while (h.length > 1 && turn(h[h.length - 2], h[h.length - 1], k) <= 0) h.pop(); h.push(k); }
      return h.slice(0, -1);
    };
    const hull = [...half(sorted), ...half(sorted.reverse())].sort((a, b) => a - b), dips = [];
    hull.forEach((a, k) => {
      const b = hull[(k + 1) % hull.length], width = Math.hypot(X(b) - X(a), Y(b) - Y(a));
      if (!width) return;
      const inner = [];
      let depth = 0;
      for (let j = (a + 1) % n; j !== b; j = (j + 1) % n) {
        const d = turn(a, b, j) / width;
        inner.push([j, d]);
        if (Math.abs(d) > Math.abs(depth)) depth = d;
      }
      if (Math.abs(depth) > 0.02 * width) dips.push({ inner, depth, width, nx: (Y(a) - Y(b)) / width, ny: (X(b) - X(a)) / width });
    });
    const alike = f => Math.min(...dips.map(f)) > 0.8 * Math.max(...dips.map(f));
    if (dips.length < 4 || !alike(d => Math.abs(d.depth)) || !alike(d => d.width)) return;
    const out = pts.slice();
    for (const { inner, depth, width, nx, ny } of dips) {
      const more = Math.min(DIP, width / 3.5) / Math.abs(depth) - 1;
      if (more > 0) for (const [j, d] of inner) { out[2 * j] += nx * d * more; out[2 * j + 1] += ny * d * more; }
    }
    item.lines = [{ ...item.lines[0], pts: out }];
  }

  /** Centres that motifs are built around, largest motif first. */
  function findCentres(items) {
    const centres = [], size = i => i.w + i.h;
    for (const item of items.filter(i => i.evenX && i.evenY).sort((a, b) => size(b) - size(a))) {
      let centre = centres.find(c => Math.abs(c.x - item.x) < NEAR && Math.abs(c.y - item.y) < NEAR);
      if (!centre) centres.push(centre = { x: item.x, y: item.y, size: size(item), item, dx: 0, dy: 0 });
      item.centre = centre;
    }
    return centres;
  }

  /** Decide for every shape how far to move it (under a knot), and which way round to draw it. */
  function arrange(items, centres, cols, rows) {
    const cellOf = (x, y) => Math.round(x) + ',' + Math.round(y), places = new Map();
    for (const item of items) {
      const key = cellOf(item.x, item.y);
      if (!places.has(key)) places.set(key, []);
      places.get(key).push(item);
    }
    const hasTwin = (item, x, y) => {
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
        for (const o of places.get(cellOf(x + a, y + b)) || []) {
          if (o.shape.fill === item.shape.fill && o.shape.stroke === item.shape.stroke && Math.abs(o.x - x) < NEAR && Math.abs(o.y - y) < NEAR
            && Math.abs(o.w - item.w) < NEAR && Math.abs(o.h - item.h) < NEAR) return true;
        }
      }
      return false;
    };
    const middle = { x: cols / 2, y: rows / 2, size: Infinity, dx: 0, dy: 0 };
    /** The nearest centre this shape is arranged around, with the directions in which it is. */
    const parentOf = (item, options) => {
      let half = null;
      const reach = c => Math.hypot(c.x - item.x, c.y - item.y);
      const near = options.filter(c => reach(c) < 2 * (c.size + item.w + item.h)).sort((a, b) => reach(a) - reach(b)).slice(0, 16);
      for (const c of [...near, middle]) {
        const onX = Math.abs(c.x - item.x) < NEAR, onY = Math.abs(c.y - item.y) < NEAR;
        const x = onX ? item.evenX : hasTwin(item, 2 * c.x - item.x, item.y);
        const y = onY ? item.evenY : hasTwin(item, item.x, 2 * c.y - item.y);
        if (x && y) return { c, x, y };
        if (x || y) half ||= { c, x, y };
      }
      return half;
    };
    const centred = v => Math.floor(v) + 0.5;
    centres.forEach((c, k) => {
      c.reachX = c.item.w / 2; c.reachY = c.item.h / 2; // how far the motif built around it extends
      const p = parentOf(c.item, centres.slice(0, k));
      const x = c.x + (p ? p.c.dx : 0), y = c.y + (p ? p.c.dy : 0);
      // Twins round in opposite directions, so that they stay equally far from the middle.
      c.flipX = !!p && p.x && c.x > p.c.x + NEAR;
      c.flipY = !!p && p.y && c.y > p.c.y + NEAR;
      c.dx = (c.flipX ? -centred(-x) : centred(x)) - c.x;
      c.dy = (c.flipY ? -centred(-y) : centred(y)) - c.y;
    });
    for (const item of items) {
      if (item.centre) {
        const { centre: c } = item;
        Object.assign(item, { flipX: c.flipX, flipY: c.flipY, dx: c.x + c.dx - item.x, dy: c.y + c.dy - item.y, mirrorX: true, mirrorY: true });
        continue;
      }
      const p = parentOf(item, centres);
      if (p) {
        item.dx = p.c.dx; item.dy = p.c.dy;
        p.c.reachX = Math.max(p.c.reachX || 0, Math.abs(item.x - p.c.x) + item.w / 2);
        p.c.reachY = Math.max(p.c.reachY || 0, Math.abs(item.y - p.c.y) + item.h / 2);
        item.flipX = p.x && item.x > p.c.x + NEAR;
        item.flipY = p.y && item.y > p.c.y + NEAR;
      }
      // A shape with one axis of its own is centred on that axis.
      if (item.evenX) { const x = item.x + item.dx; item.dx = (item.flipX ? -centred(-x) : centred(x)) - item.x; item.mirrorX = true; }
      if (item.evenY) { const y = item.y + item.dy; item.dy = (item.flipY ? -centred(-y) : centred(y)) - item.y; item.mirrorY = true; }
    }
  }

  /** A shape laid a whole number of knots inside another moves with it, and is mirrored about the same knot. */
  function followBase(item) {
    const { within: base } = item;
    item.midX = item.x + item.dx; item.midY = item.y + item.dy;
    if (!base) return;
    const { dx, dy, flipX, flipY, midX, midY } = base;
    Object.assign(item, { dx, dy, flipX, flipY, midX, midY, mirrorX: base.mirrorX && item.evenX, mirrorY: base.mirrorY && item.evenY, evenXY: base.evenXY && item.evenXY });
  }

  /**
   * A disc with a radius just over two knots reaches the outer rows with its four tips only, and comes
   * out as a diamond. Returns how much to enlarge it so that it is drawn as the next round size, 3-5-5-5-3.
   */
  function roundUp({ shape, round, w, h }) {
    const r = (w + h) / 4, full = Math.sqrt(5) + 0.02;
    return round && !shape.stroke && r > 1.98 && r < full ? full / r : 1;
  }

  /** Centre a shape on the line between two knots instead of on a knot, for an even number of knots across. */
  function centreBetween(item) {
    if (item.within) { item.between = item.within.between; return; }
    if (!item.shape.evenCount) return;
    item.between = true;
    item.dx = (item.flipX ? -1 : 1) * Math.round((item.flipX ? -1 : 1) * item.x) - item.x;
    item.dy = (item.flipY ? -1 : 1) * Math.round((item.flipY ? -1 : 1) * item.y) - item.y;
    item.midX = item.x + item.dx; item.midY = item.y + item.dy;
    item.mirrorX = item.evenX; item.mirrorY = item.evenY;
  }

  /** Turn corner-to-corner steps of a one-knot line into a staircase, adding the knot on the inside. */
  function makeStairs({ cells, W, H }) {
    const line = cells.slice(), on = i => line[i] === 2;
    for (let r = 0; r < H - 1; r++) for (let c = 0; c < W - 1; c++) {
      const a = r * W + c, b = a + 1, d = a + W, e = d + 1;
      if (on(a) && on(e) && !on(b) && !on(d)) cells[line[b] === 1 ? b : d] = 2;
      if (on(b) && on(d) && !on(a) && !on(e)) cells[line[a] === 1 ? a : e] = 2;
    }
  }

  /** Copy the first half of a symmetrical shape over its second half. */
  function mirrorCells(g, item) {
    const { cells, W, H } = g, at = (c, r) => c >= 0 && r >= 0 && c < W && r < H ? cells[r * W + c] : 0;
    const x = (item.flipX ? -1 : 1) * item.midX, y = (item.flipY ? -1 : 1) * item.midY;
    const mc = Math.floor(x) - g.c0, mr = Math.floor(y) - g.r0;
    if (item.between) { // the axis runs between two knots
      if (item.mirrorX) for (let r = 0; r < H; r++) for (let c = Math.round(x) - g.c0; c < W; c++) cells[r * W + c] = at(2 * (Math.round(x) - g.c0) - 1 - c, r);
      if (item.mirrorY) for (let r = Math.round(y) - g.r0; r < H; r++) for (let c = 0; c < W; c++) cells[r * W + c] = at(c, 2 * (Math.round(y) - g.r0) - 1 - r);
      return;
    }
    if (item.evenXY) { // also the same across its diagonals, as a circle is
      for (let r = 0; r <= mr; r++) for (let c = 0; c <= mc; c++) if (mc - c < mr - r) cells[r * W + c] = at(mc - (mr - r), mr - (mc - c));
    }
    if (item.mirrorX) for (let r = 0; r < H; r++) for (let c = mc + 1; c < W; c++) cells[r * W + c] = at(2 * mc - c, r);
    if (item.mirrorY) for (let r = mr + 1; r < H; r++) for (let c = 0; c < W; c++) cells[r * W + c] = at(c, 2 * mr - r);
  }

  // ---------- rims ----------
  // Many drawings have no real outline: a dark shape lies under a slightly smaller one and only
  // its rim shows. Rounded separately, the upper shape can cover that rim and break it.

  const VISIBLE = 0.1; // knots; a thinner gap than this is two shapes sharing an edge

  /** Distance from a point to a shape's path, in knots, and the closest point on it. */
  function nearestOn(item, x, y) {
    let best = Infinity, bx = 0, by = 0;
    x -= item.dx; y -= item.dy;
    for (const { pts, closed } of item.lines) {
      for (let i = 0, m = pts.length / 2; i < (closed || item.shape.fill ? m : m - 1); i++) {
        const j = (i + 1) % m, ax = pts[2 * i], ay = pts[2 * i + 1], ux = pts[2 * j] - ax, uy = pts[2 * j + 1] - ay;
        const len2 = ux * ux + uy * uy, t = len2 ? Math.min(1, Math.max(0, ((x - ax) * ux + (y - ay) * uy) / len2)) : 0;
        const d = (x - ax - t * ux) ** 2 + (y - ay - t * uy) ** 2;
        if (d < best) { best = d; bx = ax + t * ux; by = ay + t * uy; }
      }
    }
    return { d: Math.sqrt(best), x: bx + item.dx, y: by + item.dy };
  }

  function contains(item, x, y) {
    let wind = 0;
    x -= item.dx; y -= item.dy;
    for (const { pts } of item.lines) for (let i = 0, n = pts.length; i < n; i += 2) {
      const j = (i + 2) % n, ay = pts[i + 1], by = pts[j + 1];
      if ((ay <= y) !== (by <= y) && pts[i] + (y - ay) * (pts[j] - pts[i]) / (by - ay) > x) wind += by > ay ? 1 : -1;
    }
    return item.shape.evenOdd ? wind % 2 !== 0 : wind !== 0;
  }

  /** For each shape, the earlier shapes it lies inside of with a thin rim showing around it. */
  function findRims(items, halfStroke) {
    items.forEach((top, k) => {
      top.rims = [];
      top.strips = new Set(); // those of them whose fill shows as a thin line all the way round
      if (!top.shape.fill) return;
      const points = [];
      for (const { pts } of top.lines) {
        const step = Math.max(1, Math.floor(pts.length / 2 / 32));
        for (let i = 0; i < pts.length / 2; i += step) points.push([pts[2 * i] + top.dx, pts[2 * i + 1] + top.dy]);
      }
      for (let b = 0; b < k; b++) {
        const base = items[b], edge = halfStroke(base);
        if (!base.shape.fill && !edge) continue;
        if (Math.abs(base.x + base.dx - top.x - top.dx) > (base.w - top.w) / 2 + edge + 0.1) continue;
        if (Math.abs(base.y + base.dy - top.y - top.dy) > (base.h - top.h) / 2 + edge + 0.1) continue;
        let thin = false, strip = !!base.shape.fill && edge > 0;
        const within = points.every(([x, y]) => {
          const { d } = nearestOn(base, x, y), inside = contains(base, x, y);
          if (inside ? d + edge < 1.6 + halfStroke(top) : true) thin = true;
          const gap = inside ? d - edge - halfStroke(top) : 0; // what shows of its fill, inside its outline
          if (gap < VISIBLE || gap > 1.6) strip = false;
          return inside || d <= edge + 0.05;
        });
        if (within && (thin || strip)) { top.rims.push(base); base.isBase = true; }
        if (within && strip) { top.strips.add(base); base.hasStrip = true; }
      }
    });
  }

  /** Width of the gap between the edge of `top` next to a knot and the outer edge of `base`. */
  function rimWidth(top, base, x, y, halfStroke) {
    const p = nearestOn(top, x, y), q = nearestOn(base, p.x, p.y);
    return (contains(base, p.x, p.y) ? q.d : -q.d) + halfStroke(base) - halfStroke(top);
  }

  /** Take knots off `top` until every rim it lies on shows as an unbroken line. */
  function keepRims(top, mask, halfStroke) {
    const { c0, r0, W, H, cells } = mask;
    for (const base of top.rims) {
      const b = base.mask, strip = top.strips.has(base);
      const on = (c, r) => c >= b.c0 && r >= b.r0 && c < b.c0 + b.W && r < b.r0 + b.H && (strip ? b.cells[(r - b.r0) * b.W + c - b.c0] === 1 : b.cells[(r - b.r0) * b.W + c - b.c0] > 0);
      const cut = [];
      for (let i = 0; i < cells.length; i++) if (cells[i]) {
        const c = c0 + i % W, r = r0 + Math.floor(i / W);
        if (on(c, r) && on(c - 1, r) && on(c + 1, r) && on(c, r - 1) && on(c, r + 1)) continue;
        // The rim must be on the side where the base ends: in a corner the nearest edge can be the other one.
        const rimAt = (x, y) => rimWidth(top, base, c + 0.5 + x, r + 0.5 + y, halfStroke) >= VISIBLE;
        if (strip || (rimAt(0, 0) && [[-1, 0], [1, 0], [0, -1], [0, 1]].some(([x, y]) => !on(c + x, r + y) && rimAt(x / 2, y / 2)))) cut.push(i);
      }
      for (const i of cut) cells[i] = 0;
      if (cut.length && top.shape.stroke) { // its own outline moves inwards with it
        for (const i of cut) for (const j of [i - 1, i + 1, i - W, i + W]) if (cells[j] === 1) cells[j] = 2;
      }
    }
  }

  /** Draw the arranged shapes at `fine` pixels a knot, as colour numbers. */
  function finePicture(items, cols, rows, fine, yarn, halfStroke) {
    const w = cols * fine, h = rows * fine, labels = new Uint16Array(w * h);
    for (const item of items) {
      const { shape: s, lines } = item, X = v => (v + item.dx) * fine, Y = v => (v + item.dy) * fine;
      if (s.fill) {
        const ink = yarn(s.fill), top = Math.max(0, Math.floor(Y(item.y - item.h / 2))), end = Math.min(h, Math.ceil(Y(item.y + item.h / 2)) + 1);
        const cross = Array.from({ length: Math.max(0, end - top) }, () => []);
        for (const { pts } of lines) for (let i = 0, n = pts.length; i < n; i += 2) {
          const j = (i + 2) % n, ax = X(pts[i]), ay = Y(pts[i + 1]), bx = X(pts[j]), by = Y(pts[j + 1]);
          if (ay === by) continue;
          const lo = Math.max(top, Math.ceil(Math.min(ay, by) - 0.5)), hi = Math.min(end, Math.ceil(Math.max(ay, by) - 0.5));
          for (let r = lo; r < hi; r++) cross[r - top].push([ax + (r + 0.5 - ay) * (bx - ax) / (by - ay), by > ay ? 1 : -1]);
        }
        cross.forEach((xs, k) => {
          xs.sort((a, b) => a[0] - b[0]);
          let wind = 0;
          for (let q = 0; q + 1 < xs.length; q++) {
            wind += s.evenOdd ? 1 : xs[q][1];
            if (!(s.evenOdd ? wind % 2 : wind)) continue;
            const from = Math.max(0, Math.ceil(xs[q][0] - 0.5)), to = Math.min(w, Math.ceil(xs[q + 1][0] - 0.5));
            if (to > from) labels.fill(ink, (k + top) * w + from, (k + top) * w + to);
          }
        });
      }
      if (s.stroke) {
        const ink = yarn(s.stroke), half = Math.max(0.75, halfStroke(item) * fine);
        for (const { pts, closed } of lines) for (let i = 0, n = pts.length; i < (closed ? n : n - 2); i += 2) {
          const j = (i + 2) % n, sx = X(pts[i]), sy = Y(pts[i + 1]), ex = X(pts[j]), ey = Y(pts[j + 1]);
          const parts = Math.max(1, Math.ceil(Math.hypot(ex - sx, ey - sy) / (8 + 2 * half)));
          for (let p = 0; p < parts; p++) {
            const ax = sx + (ex - sx) * p / parts, ay = sy + (ey - sy) * p / parts, ux = (ex - sx) / parts, uy = (ey - sy) / parts, len = ux * ux + uy * uy;
            const x0 = Math.max(0, Math.floor(Math.min(ax, ax + ux) - half)), x1 = Math.min(w - 1, Math.ceil(Math.max(ax, ax + ux) + half));
            const y0 = Math.max(0, Math.floor(Math.min(ay, ay + uy) - half)), y1 = Math.min(h - 1, Math.ceil(Math.max(ay, ay + uy) + half));
            for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
              const qx = x + 0.5 - ax, qy = y + 0.5 - ay, t = len ? Math.min(1, Math.max(0, (qx * ux + qy * uy) / len)) : 0;
              if ((qx - t * ux) ** 2 + (qy - t * uy) ** 2 <= half * half) labels[y * w + x] = ink;
            }
          }
        }
      }
    }
    return { labels, w, h, x0: 0, y0: 0, cw: fine, ch: fine };
  }

  /** Repairs are found one at a time; where the drawing itself is symmetrical, make them match. */
  function evenRepairs(before, cells, cols, rows, centres, { labels, w, cw: fine }) {
    const changed = [];
    for (let i = 0; i < cells.length; i++) if (cells[i] !== before[i]) changed.push(i);
    const motifs = centres.map(c => ({
      mx: Math.round(2 * (c.x + c.dx) - 1), my: Math.round(2 * (c.y + c.dy) - 1), w: c.reachX, h: c.reachY, diagonal: c.item.evenXY,
    }));
    /** Is the drawing around knot (c, r) the mirror image of that around its twin? */
    const alike = (c, r, twin) => {
      let off = 0;
      for (let y = (r - 1) * fine; y < (r + 2) * fine; y++) for (let x = (c - 1) * fine; x < (c + 2) * fine; x++) {
        const [X, Y] = twin((x + 0.5) / fine - 0.5, (y + 0.5) / fine - 0.5), px = Math.round((X + 0.5) * fine - 0.5), py = Math.round((Y + 0.5) * fine - 0.5);
        if (x < 0 || y < 0 || px < 0 || py < 0 || x >= w || px >= w) continue;
        if (labels[y * w + x] !== labels[py * w + px]) off++;
      }
      return off <= fine * fine; // a ninth: rounding along the edges
    };
    for (const { mx, my, w: reachX, h: reachY, diagonal } of [{ mx: cols - 1, my: rows - 1, w: cols, h: rows }, ...motifs]) {
      const even = (twin, second) => {
        for (let k = 0; k < changed.length; k++) {
          const i = changed[k], c = i % cols, r = (i - c) / cols;
          if (Math.abs(2 * c - mx) > 2 * reachX + 1 || Math.abs(2 * r - my) > 2 * reachY + 1) continue;
          const [C, R] = twin(c, r), j = R * cols + C;
          if (C < 0 || R < 0 || C >= cols || R >= rows || cells[i] === cells[j] || !alike(c, r, twin)) continue;
          if (second(c, r)) cells[i] = cells[j];
          else { cells[j] = cells[i]; changed.push(j); }
        }
      };
      if (diagonal) even((c, r) => [(mx - my) / 2 + r, (my - mx) / 2 + c], (c, r) => 2 * c - mx > 2 * r - my);
      even((c, r) => [mx - c, r], c => 2 * c > mx);
      even((c, r) => [c, my - r], (c, r) => 2 * r > my);
    }
  }

  /** Number of separate pieces these knots form where they have colour `ink`; corners count as joined. */
  function countPieces(knots, cells, cols, ink) {
    const left = new Set(knots.filter(i => cells[i] === ink));
    let n = 0;
    for (const start of left) {
      const todo = [start];
      n++; left.delete(start);
      for (const i of todo) for (let k = 0; k < 8; k++) {
        const c = i % cols + DX[k], j = i + DY[k] * cols + DX[k];
        if (c >= 0 && c < cols && left.delete(j)) todo.push(j);
      }
    }
    return n;
  }

  /** A repair to something small beside a motif's outline must not break that outline: if it did, put it back. */
  function keepBorders(borders, before, cells, cols) {
    for (const { knots, ink } of borders) {
      const shown = knots.filter(i => before[i] === ink);
      // A repair may lead the line round by the knots next to it; that is not a break.
      const around = [...new Set(shown.flatMap(i => [i, ...DX.map((dx, k) => i + DY[k] * cols + dx)]))];
      if (countPieces(around, cells, cols, ink) > countPieces(around, before, cols, ink)) for (const i of shown) cells[i] = ink;
    }
  }

  /**
   * Outlines of second priority give way to the filling: such an outline only gets the knots it covers
   * more of than anything else does. `lineOf` holds which outline each knot was drawn for, or -1.
   */
  function yieldOutlines(cells, cols, rows, outlines, lineOf, ink, { labels, w, cw: fine }) {
    const drawn = cells.slice();
    for (let i = 0; i < cells.length; i++) {
      const c = i % cols, r = (i - c) / cols;
      let id = lineOf[i];
      if (id >= 0 && outlines[id].priority !== 2) continue; // first priority keeps its knots
      for (let k = 0; k < 8 && id < 0; k++) {
        const x = c + DX[k], y = r + DY[k];
        if (x >= 0 && y >= 0 && x < cols && y < rows && lineOf[y * cols + x] >= 0 && outlines[lineOf[y * cols + x]].priority === 2) id = lineOf[y * cols + x];
      }
      if (id < 0) continue;
      const found = new Map();
      for (let y = r * fine; y < (r + 1) * fine; y++) for (let x = c * fine; x < (c + 1) * fine; x++) {
        const v = labels[y * w + x];
        found.set(v, (found.get(v) || 0) + 1);
      }
      const most = [...found].sort((a, b) => b[1] - a[1])[0][0], v = ink(outlines[id].color);
      if (most === v || (lineOf[i] === id && drawn[i] === v)) cells[i] = most;
    }
  }

  // ---------- whole drawing -> knot map ----------

  /**
   * options: { area: {x,y,w,h}, cols, knotHeight (height/width of a knot), widths: {outlineKey: knots}, styles }
   * styles: { looks, tips } as in styles.js, and outlines: {outlineKey: { steps: 'stairs', priority: 2 }}
   */
  function makeKnotMap(shapes, { area, cols, knotHeight = 1, widths = {}, styles = {} }) {
    shapes = root.KnotStyles.applyStyles(shapes, styles, { w: area.w / cols, h: area.w / cols * knotHeight });
    let cellW, cellH, rows, y0, items, centres;
    const layOut = oddRows => {
      cellW = area.w / cols; cellH = cellW * knotHeight;
      rows = Math.max(1, Math.ceil(area.h / cellH - 1e-6));
      if (oddRows) rows |= 1;
      y0 = area.y - (rows * cellH - area.h) / 2; // share the leftover between top and bottom
      const placed = shapes.map(s => s.subpaths.map(p => ({
        closed: p.closed,
        pts: p.pts.map((v, i) => i % 2 ? (v - y0) / cellH : (v - area.x) / cellW),
      })));
      const straight = root.KnotSnap.snapEdges(placed.flat(), cellH / cellW);
      const drawn = shapes.map((s, k) => ({ lines: straight.splice(0, placed[k].length), fill: s.fill, stroke: s.stroke }));
      const bands = root.KnotBands.evenBands(drawn);
      items = shapes.map((s, k) => describe(s, (bands[k] || drawn[k]).lines));
      bands.forEach((b, k) => { if (b) { items[k].within = items[b.base]; items[b.base].hasBand = true; } });
      items.forEach(deepenDips);
      centres = findCentres(items);
    };
    layOut(false);
    // A motif in the middle of the piece needs a middle knot, so the counts must be odd.
    const inMiddle = centres.some(c => Math.abs(c.x - cols / 2) < 0.5 && Math.abs(c.y - rows / 2) < 0.5);
    if (inMiddle && !(cols & rows & 1)) { cols |= 1; layOut(true); }
    arrange(items, centres, cols, rows);
    items.forEach(item => { followBase(item); centreBetween(item); });
    const halfStroke = item => item.shape.stroke ? item.shape.strokeWidth / Math.sqrt(cellW * cellH) / 2 : 0;
    findRims(items, halfStroke);
    const owner = new Int32Array(cols * rows).fill(-1); // which shape's fill shows at each knot
    const lineOf = new Int32Array(cols * rows).fill(-1); // which entry of `outlines` was drawn at each knot
    const stroked = new Uint8Array(cols * rows); // knots that show a real outline
    const exact = new Uint8Array(cols * rows); // knots of shapes whose bands were laid out in whole knots
    const motifOf = new Array(cols * rows).fill(null); // middle of the symmetrical shape showing at each knot
    const below = new Uint16Array(cols * rows); // what it covered
    const cells = new Uint16Array(cols * rows); // 0 = ground, otherwise palette index + 1
    const palette = [], index = new Map();
    const yarn = color => {
      if (!index.has(color)) { palette.push(color); index.set(color, palette.length); }
      return index.get(color);
    };
    const unit = Math.sqrt(cellW * cellH);
    const outlines = listOutlines(shapes).map(o => {
      const trueKnots = o.width / unit, auto = Math.max(1, Math.round(trueKnots));
      const knots = widths[o.key] || auto;
      // A one-knot line steps corner to corner on diagonals, so on average it covers 0.9 of a knot.
      const off = (knots === 1 ? 0.9 : knots) / trueKnots - 1;
      // Knots are whole, so a width can land well off the drawing. `off` is by how much, 0 if minor.
      const { steps, priority = 1 } = styles.outlines?.[o.key] || {};
      return { ...o, trueKnots, auto, knots, off: Math.abs(off) >= 0.15 ? off : 0, steps, priority };
    });
    const idOf = new Map(outlines.map((o, i) => [o.key, i]));
    const borders = []; // outlines of the motifs that others are arranged around
    let lostFills = 0, evened = [];

    for (const [id, item] of items.entries()) {
      const s = item.shape, { flipX, flipY } = item, grow = roundUp(item);
      const lines = item.lines.map(p => ({
        closed: p.closed,
        pts: p.pts.map((v, i) => i % 2 ? (flipY ? -1 : 1) * (item.y + (v - item.y) * grow + item.dy) : (flipX ? -1 : 1) * (item.x + (v - item.x) * grow + item.dx)),
      }));
      const line = s.stroke ? idOf.get(outlineKey(s)) : -1, knots = s.stroke ? outlines[line].knots : 0;
      const g = rasterShape(lines, {
        fill: !!s.fill, evenOdd: s.evenOdd, squareCorners: s.squareCorners, knots, trimTips: !s.stroke && root.KnotBands.isStraight(item.lines),
      });
      if (knots === 1 && outlines[line].steps === 'stairs') makeStairs(g);
      mirrorCells(g, item);
      const ink = [0, s.fill ? yarn(s.fill) : 0, s.stroke ? yarn(s.stroke) : 0];
      const mask = { c0: flipX ? -g.c0 - g.W : g.c0, r0: flipY ? -g.r0 - g.H : g.r0, W: g.W, H: g.H, cells: g.cells };
      if (flipX) for (let r = 0; r < g.H; r++) g.cells.subarray(r * g.W, (r + 1) * g.W).reverse();
      if (flipY) { g.cells.reverse(); for (let r = 0; r < g.H; r++) g.cells.subarray(r * g.W, (r + 1) * g.W).reverse(); }
      keepRims(item, mask, halfStroke);
      if (item.isBase) item.mask = mask;
      const motif = item.between ? { mx: Math.round(2 * item.midX - 1), my: Math.round(2 * item.midY - 1), diagonal: false } : item.centre ? item.centre.mirror ||= { mx: Math.round(2 * (item.x + item.dx) - 1), my: Math.round(2 * (item.y + item.dy) - 1), diagonal: item.evenXY } : null;
      let filled = 0;
      const touching = [], border = { knots: [], ink: ink[2] };
      if (s.stroke && item.centre) borders.push(border);
      const strip = { knots: [], ink: ink[1] };
      if (item.hasStrip && item.centre) borders.push(strip);
      for (let r = 0; r < g.H; r++) for (let c = 0; c < g.W; c++) {
        const v = g.cells[r * g.W + c];
        if (!v) continue;
        if (v === 1) filled++;
        const C = c + mask.c0, R = r + mask.r0, at = R * cols + C;
        if (C < 0 || R < 0 || C >= cols || R >= rows) continue;
        below[at] = cells[at];
        cells[at] = ink[v];
        (v === 2 ? border : strip).knots.push(at);
        owner[at] = v === 1 ? id : -1;
        lineOf[at] = v === 2 ? line : -1;
        motifOf[at] = motif;
        exact[at] = item.within || item.hasBand ? 1 : 0;
        stroked[at] = v === 2 || item.hasStrip || item.hasBand ? 1 : 0;
      }
      // Two shapes side by side with a thin line of the shape below showing between them.
      if (s.fill) for (let r = 0; r < g.H; r++) for (let c = 0; c < g.W; c++) {
        const C = c + mask.c0, R = r + mask.r0, at = R * cols + C;
        if (g.cells[r * g.W + c] !== 1 || C < 1 || R < 1 || C >= cols - 1 || R >= rows - 1) continue;
        for (const to of [at - 1, at + 1, at - cols, at + cols]) {
          const other = items[owner[to]];
          if (other && other !== item && !item.rims.includes(other)) touching.push([at, to, other]);
        }
      }
      for (const [at, to, other] of touching) {
        if (owner[at] !== id || items[owner[to]] !== other) continue;
        const x = at % cols + 0.5, y = Math.floor(at / cols) + 0.5, p = nearestOn(item, x, y), q = nearestOn(other, p.x, p.y);
        if (contains(other, p.x, p.y) || q.d < VISIBLE) continue;
        // The shape that fills less of its knot gives way, but never one that is a rim itself.
        if (item.isBase && other.isBase) continue;
        const x2 = to % cols + 0.5, y2 = Math.floor(to / cols) + 0.5, deep = (o, a, b) => (contains(o, a, b) ? 1 : -1) * nearestOn(o, a, b).d;
        const loser = item.isBase || (!other.isBase && deep(other, x2, y2) < deep(item, x, y) - 1e-6) ? to : at;
        if (below[loser] === cells[at] || below[loser] === cells[to]) continue;
        cells[loser] = below[loser];
        owner[loser] = -1;
      }
      if (s.fill && !filled) lostFills++;
    }
    // Finer samples follow thin lines better; very large pieces use fewer to stay responsive.
    const size = cols * rows, fine = size < 2e5 ? 5 : size < 1.2e6 ? 4 : size < 5e6 ? 3 : 0;
    if (fine) {
      const before = cells.slice(), picture = finePicture(items, cols, rows, fine, yarn, halfStroke);
      root.KnotLines.keepLines(cells, cols, rows, picture, palette.length);
      evenRepairs(before, cells, cols, rows, centres, picture);
      keepBorders(borders, before, cells, cols);
      exact.forEach((is, i) => { if (is) cells[i] = before[i]; }); // nothing to repair there
      evened = root.KnotLines.evenLines(cells, cols, rows, finePicture(items, cols, rows, size < 6e4 ? 8 : fine, yarn, halfStroke), (v, width) => {
        const own = outlines.filter(o => yarn(o.color) === v).sort((a, b) => Math.abs(a.trueKnots - width) - Math.abs(b.trueKnots - width))[0];
        return own && Math.abs(own.trueKnots - width) < 0.5 ? own.knots : 0;
      }, i => stroked[i] === 1, i => motifOf[i]);
      if (outlines.some(o => o.priority === 2)) {
        // A width set by hand counts here too.
        const half = item => item.shape.stroke && widths[outlineKey(item.shape)] ? widths[outlineKey(item.shape)] / 2 : halfStroke(item);
        yieldOutlines(cells, cols, rows, outlines, lineOf, yarn, finePicture(items, cols, rows, fine, yarn, half));
      }
    }
    const counts = new Array(palette.length + 1).fill(0);
    for (const v of cells) counts[v]++;
    return { cols, rows, x: area.x, y: y0, cellW, cellH, cells, palette, counts, outlines, lostFills, linesChecked: fine > 0, lines: evened };
  }

  /** Grid width at which the thinnest outline is about one knot wide. */
  function suggestCols(shapes, area) {
    const widths = shapes.filter(s => s.stroke).map(s => s.strokeWidth);
    const n = widths.length ? Math.round(area.w / Math.min(...widths)) : 150;
    return Math.min(600, Math.max(40, n));
  }

  root.KnotEngine = { parsePath, flattenPath, resolveShapes, listOutlines, artworkBounds, rasterShape, makeKnotMap, suggestCols };
})(typeof globalThis !== 'undefined' ? globalThis : this);
