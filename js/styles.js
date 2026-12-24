/* The choices a designer makes about how shapes become knots: size variants and corner styles.
 * Both change the geometry before it is laid on the grid, so the engine treats the result like any drawing.
 * No DOM, so it also runs in Node. */
(function (root) {
  'use strict';
  const TIP = 118;      // degrees; a point opening wider than this is a curve, not a tip
  const REACH = 0.055;  // how far to look to each side of a tip, as a part of the shape's size
  const SAMPLES = 1000; // points along a length equal to the shape's size

  /** Shapes that share a fill and an outline are one kind of shape. */
  const lookKey = s => `${s.fill || 'none'}|${s.stroke ? `${s.stroke}/${+s.strokeWidth.toFixed(2)}` : 'none'}`;

  function boundsOf(paths) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const { pts } of paths) for (let i = 0; i < pts.length; i += 2) {
      x0 = Math.min(x0, pts[i]); x1 = Math.max(x1, pts[i]);
      y0 = Math.min(y0, pts[i + 1]); y1 = Math.max(y1, pts[i + 1]);
    }
    return { x: (x0 + x1) / 2, y: (y0 + y1) / 2, w: x1 - x0, h: y1 - y0 };
  }

  /** Evenly spaced points along a closed path. */
  function resample(pts, step) {
    const n = pts.length / 2, out = [], lengths = [];
    let total = 0, i = 0, done = 0;
    for (let k = 0; k < n; k++) {
      const j = (k + 1) % n, l = Math.hypot(pts[2 * j] - pts[2 * k], pts[2 * j + 1] - pts[2 * k + 1]);
      lengths.push(l); total += l;
    }
    const count = Math.round(total / step);
    for (let k = 0; k < count; k++) {
      const at = k * total / count;
      while (i < n - 1 && done + lengths[i] < at) done += lengths[i++];
      const t = lengths[i] ? Math.min(1, (at - done) / lengths[i]) : 0, j = (i + 1) % n;
      out.push([pts[2 * i] + t * (pts[2 * j] - pts[2 * i]), pts[2 * i + 1] + t * (pts[2 * j + 1] - pts[2 * i + 1])]);
    }
    return out;
  }

  /**
   * Sample a closed path and find where it turns sharply. Everything is measured against the size of the
   * path, never the grid, so a tip has the same number at every quality.
   */
  function corners({ pts, closed }) {
    const box = boundsOf([{ pts }]), size = Math.max(box.w, box.h);
    if (!closed || !(size > 0)) return null;
    const step = size / SAMPLES, p = resample(pts, step), n = p.length, d = Math.round(REACH * SAMPLES);
    if (n < 4 * d) return null;
    const angle = p.map((q, i) => {
      const a = p[(i - d + n) % n], b = p[(i + d) % n], ux = a[0] - q[0], uy = a[1] - q[1], vx = b[0] - q[0], vy = b[1] - q[1];
      return Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)) * 180 / Math.PI;
    });
    let area = 0;
    p.forEach((q, i) => { const r = p[(i + 1) % n]; area += q[0] * r[1] - r[0] * q[1]; });
    const found = [];
    angle.forEach((a, i) => {
      if (a > TIP) return;
      for (let k = 1; k <= d; k++) if (angle[(i - k + n) % n] < a || angle[(i + k) % n] <= a) return;
      const u = p[(i - d + n) % n], q = p[i], v = p[(i + d) % n];
      found.push({ i, x: q[0], y: q[1], angle: a, tip: ((q[0] - u[0]) * (v[1] - q[1]) - (q[1] - u[1]) * (v[0] - q[0])) * area > 0 });
    });
    return { p, step, size, box, found };
  }

  const cache = new WeakMap(); // finding corners is slow and a path never changes
  function cornersOf(path) {
    if (!cache.has(path)) cache.set(path, corners(path));
    return cache.get(path);
  }

  /** Every outward point of the drawing: { id, shape, x, y }. */
  function findTips(shapes) {
    return shapes.flatMap((s, shape) => s.subpaths.flatMap((path, k) => (cornersOf(path)?.found || [])
      .filter(c => c.tip).map((c, t) => ({ id: `${shape}/${k}/${t}`, shape, x: c.x, y: c.y }))));
  }

  /** Drop points that a straight line between their neighbours would pass through anyway. */
  function simplify(points, tol) {
    const keep = new Uint8Array(points.length), todo = [[0, points.length - 1]];
    keep[0] = keep[points.length - 1] = 1;
    while (todo.length) {
      const [a, b] = todo.pop(), dx = points[b][0] - points[a][0], dy = points[b][1] - points[a][1], len = dx * dx + dy * dy;
      let far = tol, at = 0;
      for (let k = a + 1; k < b; k++) {
        const qx = points[k][0] - points[a][0], qy = points[k][1] - points[a][1];
        const t = len ? Math.min(1, Math.max(0, (qx * dx + qy * dy) / len)) : 0, off = Math.hypot(qx - t * dx, qy - t * dy);
        if (off > far) { far = off; at = k; }
      }
      if (at) { keep[at] = 1; todo.push([a, at], [at, b]); }
    }
    return points.filter((_, k) => keep[k]);
  }

  const unitVector = (x, y) => { const l = Math.hypot(x, y) || 1; return [x / l, y / l]; };

  // reach: how much of the petal is redrawn; full: 0 follows its sides, 1 makes a square-shouldered cap.
  const STYLES = { pointed: { reach: 1 }, smooth: { reach: 1.1, full: 0.75 }, wide: { reach: 1.7, full: 0.95 } };

  /** Redraw the tips of one path. styleOf(k) gives the style of its k-th tip. */
  function shapeTips(path, centre, cell, styleOf) {
    const c = cornersOf(path);
    if (!c) return path;
    const { p, step, size, found } = c, n = p.length, knot = Math.sqrt(cell.w * cell.h);
    const skip = new Uint8Array(n), put = new Map();
    let tip = 0;
    found.forEach((f, at) => {
      if (!f.tip) return;
      const style = STYLES[styleOf(tip++)];
      if (!style) return;
      // Leave the neighbouring corners alone.
      const gap = o => o === f ? n : Math.min((o.i - f.i + n) % n, (f.i - o.i + n) % n);
      const room = 0.45 * Math.min(gap(found[(at + 1) % found.length]), gap(found[(at + found.length - 1) % found.length]));
      const r = Math.floor(Math.min(room, style.reach * Math.max(2.5 * knot, 0.065 * size) / step));
      if (r < 5) return;
      const A = p[(f.i - r + n) % n], B = p[(f.i + r) % n], mx = (A[0] + B[0]) / 2, my = (A[1] + B[1]) / 2;
      const u = unitVector(f.x - mx, f.y - my);
      // A blunt tip needs up to a knot more length before it reads as a point.
      const more = style.full ? 0 : knot * Math.min(1, Math.max(0, (f.angle - 75) / 30));
      // It ends in the middle of a knot, counted from the middle of the shape, so matching tips match.
      const snap = (v, mid, w) => mid + Math.sign(v - mid) * Math.round(Math.abs(v - mid) / w) * w;
      const T = [snap(f.x + u[0] * more, centre.x, cell.w), snap(f.y + u[1] * more, centre.y, cell.h)];
      const points = [];
      if (!style.full) points.push(A, T, B);
      else {
        const h = Math.hypot(T[0] - mx, T[1] - my), to = unitVector(T[0] - mx, T[1] - my);
        const handle = (end, before) => { // a curve leaving `end` along the side of the petal, turned towards the tip
          const side = unitVector(end[0] - before[0], end[1] - before[1]);
          const [x, y] = unitVector(side[0] * (1 - style.full) + to[0] * style.full, side[1] * (1 - style.full) + to[1] * style.full);
          const l = h / 0.75 / Math.max(0.3, x * to[0] + y * to[1]);
          return [end[0] + x * l, end[1] + y * l];
        };
        const C = handle(A, p[(f.i - r - 4 + n) % n]), D = handle(B, p[(f.i + r + 4) % n]);
        for (let q = 0; q <= 24; q++) {
          const t = q / 24, w = 1 - t;
          points.push([0, 1].map(k => w * w * w * A[k] + 3 * w * w * t * C[k] + 3 * w * t * t * D[k] + t * t * t * B[k]));
        }
      }
      for (let k = -r; k <= r; k++) skip[(f.i + k + n) % n] = 1;
      put.set((f.i - r + n) % n, points);
    });
    if (!put.size) return path;
    const out = [];
    for (let i = 0; i < n; i++) { if (put.has(i)) out.push(...put.get(i)); else if (!skip[i]) out.push(p[i]); }
    return { ...path, pts: simplify(out, size / 5000).flat() };
  }

  /** Slim and full are one to two knots smaller or larger over all; tiny shapes change less, so none disappears. */
  function resize(paths, box, cell, by) {
    const size = Math.max(box.w / cell.w, box.h / cell.h), change = Math.min(Math.max(1, Math.min(2, 0.12 * size)), 0.3 * size);
    const k = 1 + by * change / size;
    return paths.map(p => ({ ...p, pts: p.pts.map((v, i) => i % 2 ? box.y + (v - box.y) * k : box.x + (v - box.x) * k) }));
  }

  /**
   * Apply the chosen styles. `looks` holds { size: 'slim' | 'full' | 'even', corners: 'pointed' | 'smooth' | 'wide' }
   * by lookKey, and `tips` a corner style (or 'drawn') by tip id, which goes before that of the look.
   */
  function applyStyles(shapes, { looks = {}, tips = {} }, cell) {
    const own = new Set(Object.keys(tips).map(id => +id.split('/')[0]));
    return shapes.map((s, k) => {
      const { size, corners: style } = looks[lookKey(s)] || {};
      if (!size && !style && !own.has(k)) return s;
      let { subpaths } = s;
      const box = boundsOf(subpaths);
      if (style || own.has(k)) subpaths = subpaths.map((path, j) => shapeTips(path, box, cell, t => tips[`${k}/${j}/${t}`] || style));
      if (size === 'slim' || size === 'full') subpaths = resize(subpaths, box, cell, size === 'full' ? 1 : -1);
      return { ...s, subpaths, evenCount: size === 'even' };
    });
  }

  /** The kinds of shape in a drawing, in drawing order: { key, fill, stroke, shapes, tips }. */
  function listLooks(shapes) {
    const looks = new Map(), tips = findTips(shapes);
    for (const s of shapes) {
      const key = lookKey(s);
      if (!looks.has(key)) looks.set(key, { key, fill: s.fill, stroke: s.stroke, shapes: 0, tips: 0 });
      looks.get(key).shapes++;
    }
    for (const t of tips) looks.get(lookKey(shapes[t.shape])).tips++;
    return [...looks.values()];
  }

  root.KnotStyles = { lookKey, listLooks, findTips, applyStyles };
})(typeof globalThis !== 'undefined' ? globalThis : this);
