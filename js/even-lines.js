/* Gives every line one width in whole knots, the same along its whole length.
 *
 * A line may be a real outline, or only the strip that shows between two stacked fills. Rounding the two
 * sides of a strip separately makes it one knot wide here and two there. So find the lines in the finished
 * picture, trace the middle of each, and draw it again with a fixed number of knots across.
 * No DOM, so it also runs in Node. */
(function (root) {
  'use strict';
  if (!root.KnotLines && typeof require === 'function') require('./lines.js'); // Node; the page loads it itself
  const { DX, DY, spare, thickness, trace } = root.KnotLines;
  const WIDEST = 3.6;  // knots; anything wider is a shape, not a line
  const FINEST = 0.35; // knots; a hairline between two shapes that nearly meet is not meant to be seen
  const LONG = 8;      // a line is at least this many times as long as it is wide

  const quantile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];

  /** Connected parts of the picture that are lines: { v, width (knots), spine (pixels along the middle) }. */
  function findLines({ labels, w, h, cw, ch }) {
    const knot = Math.sqrt(cw * ch), limit = Math.min(254, Math.round(WIDEST * knot));
    const thick = thickness(labels, w, h, limit), mark = trace(labels, thick, w, h, limit);
    const seen = new Uint8Array(labels.length), lines = [];
    for (let s = 0; s < labels.length; s++) {
      if (seen[s] || !labels[s]) continue;
      const v = labels[s], area = [s], spine = [], widths = [];
      let narrow = 0;
      seen[s] = 1;
      for (const i of area) {
        const x = i % w;
        if (thick[i] <= limit) narrow++;
        if (mark[i] === 1) { spine.push(i); widths.push(thick[i]); }
        for (const j of [x ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
          if (j >= 0 && j < labels.length && !seen[j] && labels[j] === v) { seen[j] = 1; area.push(j); }
        }
      }
      if (spine.length < 3 * knot || narrow < 0.85 * area.length) continue;
      widths.sort((a, b) => a - b);
      const wide = quantile(widths, 0.5), even = quantile(widths, 0.2) / quantile(widths, 0.8);
      // Leaves and petals are long too, but they swell in the middle; a line does not.
      if (wide < FINEST * knot || spine.length < LONG * wide || even < 0.55) continue;
      const paths = toPaths(spine, w, Math.max(knot, wide)), long = paths.reduce((sum, { p }) => sum + p.length, 0);
      if (long < Math.max(LONG * wide, 12 * knot)) continue; // a small ring or dot
      lines.push({ v, width: wide / knot, paths, area });
    }
    return lines;
  }

  /** Split a spine into paths that run between ends and junctions. Short side twigs are dropped. */
  function toPaths(spine, w, twig) {
    const on = new Set(spine);
    const next = i => {
      const out = [], x = i % w;
      for (let k = 0; k < 8; k++) {
        const j = i + DY[k] * w + DX[k];
        if (x + DX[k] < 0 || x + DX[k] >= w || !on.has(j)) continue;
        // A diagonal step is not a link of its own if the way round the corner is there as well.
        if (k % 2 && (on.has(i + DX[k]) || on.has(i + DY[k] * w))) continue;
        out.push(j);
      }
      return out;
    };
    const walk = () => {
      const paths = [], used = new Set(), link = (a, b) => a < b ? a + ',' + b : b + ',' + a;
      const follow = (from, to) => {
        const path = [from];
        for (let a = from, b = to; ;) {
          used.add(link(a, b)); path.push(b);
          const on = next(b);
          if (on.length !== 2 || b === from) return path;
          [a, b] = [b, on[0] === a ? on[1] : on[0]];
        }
      };
      for (const i of on) { const n = next(i); if (n.length !== 2) for (const j of n) if (!used.has(link(i, j))) paths.push(follow(i, j)); }
      for (const i of on) { const n = next(i); if (n.length === 2 && !used.has(link(i, n[0]))) paths.push(follow(i, n[0])); }
      return paths;
    };
    for (let round = 0; round < 3; round++) {
      let cut = false;
      for (const p of walk()) {
        const a = next(p[0]).length, b = next(p[p.length - 1]).length;
        if (p.length > twig || Math.min(a, b) !== 1 || Math.max(a, b) < 3) continue;
        for (const i of a === 1 ? p.slice(0, -1) : p.slice(1)) on.delete(i);
        cut = true;
      }
      if (!cut) break;
    }
    return walk().map(p => ({ p, closed: p[0] === p[p.length - 1], endA: next(p[0]).length === 1, endB: next(p[p.length - 1]).length === 1 }));
  }

  /** Pixel path -> smooth points in knots. Free ends are drawn out again to where the line stopped. */
  function smooth({ p, closed, endA, endB }, { w, x0, y0, cw, ch }, width) {
    const n = p.length, X = p.map(i => (i % w + 0.5 - x0) / cw), Y = p.map(i => (Math.floor(i / w) + 0.5 - y0) / ch);
    const knot = Math.sqrt(cw * ch), most = Math.max(1, Math.round(0.6 * knot)), out = [], m = closed ? n - 1 : n;
    // Real corners keep their place, or every point in the drawing would be blunted.
    const arm = Math.max(2, Math.round(1.2 * knot)), sharp = [], turn = new Float64Array(m);
    for (let k = closed ? 0 : arm; k < (closed ? m : n - arm) && m > 2 * arm; k++) {
      const a = (k - arm + m) % m, b = (k + arm) % m, ux = X[k] - X[a], uy = Y[k] - Y[a], vx = X[b] - X[k], vy = Y[b] - Y[k];
      turn[k] = Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy));
    }
    for (let k = 0; k < m; k++) {
      if (turn[k] < 1.1) continue;
      let top = true;
      for (let d = 1; d <= arm && top; d++) top = turn[k] >= turn[(k + d) % m] && turn[k] > turn[(k - d + m) % m];
      if (top) sharp.push(k);
    }
    const toCorner = k => sharp.reduce((d, c) => Math.min(d, Math.abs(k - c), closed ? m - Math.abs(k - c) : Infinity), Infinity);
    for (let k = 0; k < n; k++) {
      const r = Math.min(most, toCorner(k % m), closed ? n - 1 >> 1 : Math.min(k, n - 1 - k)); // ends stay where they are
      let x = 0, y = 0;
      for (let d = -r; d <= r; d++) { const j = closed ? (k + d + n - 1) % (n - 1) : k + d; x += X[j]; y += Y[j]; }
      out.push([x / (2 * r + 1), y / (2 * r + 1)]);
    }
    const stretch = (a, b) => {
      const dx = a[0] - b[0], dy = a[1] - b[1], d = Math.hypot(dx, dy) || 1, more = Math.min(0.5, width / 2);
      return [a[0] + dx / d * more, a[1] + dy / d * more];
    };
    const back = Math.min(n - 1, 2 * most);
    if (endA) out.unshift(stretch(out[0], out[back]));
    if (endB) out.push(stretch(out[out.length - 1], out[out.length - 1 - back]));
    return out;
  }

  /**
   * Knots of a path that is n knots wide. Where it runs mostly sideways every column gets exactly n knots,
   * elsewhere every row does. `lean(at, step)` may move a run so that it lies against a neighbouring line.
   */
  function drawPath(points, closed, n, cols, rows, lean) {
    const out = new Set(), m = points.length, reach = Math.max(2, Math.round(m / Math.max(1, length(points)) * 0.9));
    const put = (c, r) => { if (c >= 0 && r >= 0 && c < cols && r < rows) out.add(r * cols + c); };
    let flat = null, last = null;
    const dot = ([x, y]) => [Math.floor(x), Math.floor(y)];
    const run = (c, r, sideways) => {
      const move = lean ? lean(c, r, sideways) : 0;
      for (let k = 0; k < n; k++) sideways ? put(c, r + k + move) : put(c + k + move, r);
      const mid = sideways ? [c, r + move + (n - 1 >> 1)] : [c + move + (n - 1 >> 1), r];
      // Join up with the run before, at corners and where the direction changes.
      if (last) {
        const dx = mid[0] - last[0], dy = mid[1] - last[1], steps = Math.max(Math.abs(dx), Math.abs(dy));
        if (steps > 1 && steps < 5) for (let k = 1; k < steps; k++) {
          const x = Math.round(last[0] + dx * k / steps), y = Math.round(last[1] + dy * k / steps);
          for (let j = 0; j < n; j++) sideways ? put(x, y - (n - 1 >> 1) + j) : put(x - (n - 1 >> 1) + j, y);
        }
      }
      last = mid;
    };
    if (!closed) { last = dot(points[0]); if (n === 1) put(...last); }
    for (let k = 1; k < m; k++) {
      const a = points[closed ? (k - reach + m - 1) % (m - 1) : Math.max(0, k - reach)], b = points[closed ? (k + reach) % (m - 1) : Math.min(m - 1, k + reach)];
      const dx = Math.abs(b[0] - a[0]), dy = Math.abs(b[1] - a[1]);
      if (flat === null || (flat ? dy > 1.15 * dx : dx > 1.15 * dy)) flat = dx >= dy;
      const [px, py] = points[k - 1], [qx, qy] = points[k], [p, q] = flat ? [px, qx] : [py, qy];
      const lo = Math.ceil(Math.min(p, q) - 0.5), hi = Math.ceil(Math.max(p, q) - 0.5);
      for (let i = lo; i < hi; i++) {
        const t = (i + 0.5 - p) / (q - p), across = flat ? py + t * (qy - py) : px + t * (qx - px), from = Math.ceil(across - n / 2 - 0.5);
        flat ? run(i, from, true) : run(from, i, false);
      }
    }
    if (!closed && n === 1) { const [c, r] = dot(points[m - 1]); if (last[0] !== c || last[1] !== r) run(c, r, flat); }
    if (!out.size) put(...dot(points[m >> 1]));
    return out;
  }
  const length = points => points.reduce((sum, p, k) => k ? sum + Math.hypot(p[0] - points[k - 1][0], p[1] - points[k - 1][1]) : 0, 0);

  /** The upper left quarter of a line round a symmetrical motif, repeated on its other sides. */
  function mirrored(at, { mx, my, diagonal }, cols, rows, free) {
    const out = new Set();
    for (const i of at) {
      const c = 2 * (i % cols) - mx, r = 2 * Math.floor(i / cols) - my;
      if (c > 0 || r > 0 || (diagonal && c < r)) continue;
      for (const [a, b] of diagonal ? [[c, r], [r, c]] : [[c, r]]) for (const x of [a, -a]) for (const y of [b, -b]) {
        const C = (x + mx) / 2, R = (y + my) / 2, j = R * cols + C;
        if (C >= 0 && R >= 0 && C < cols && R < rows && free(j)) out.add(j);
      }
    }
    return out;
  }

  /** How far a line is from being n knots wide everywhere and in one piece. */
  function faults(at, n, cols) {
    const has = (i, d) => at.has(i + d) && (Math.abs(d) >= cols || Math.floor((i + d) / cols) === Math.floor(i / cols));
    const run = (i, d) => { let k = 1; for (let j = i; has(j, d); j += d) k++; for (let j = i; has(j, -d); j -= d) k++; return k; };
    let sum = 0;
    for (const i of at) if (n === 1 ? has(i, 1) && has(i, cols) && at.has(i + cols + 1) : Math.min(run(i, 1), run(i, cols)) !== n) sum++;
    const left = new Set(at);
    let pieces = 0;
    for (const start of left) {
      const todo = [start];
      pieces++; left.delete(start);
      for (const i of todo) for (let k = 0; k < 8; k++) {
        const c = i % cols + DX[k], j = i + DY[k] * cols + DX[k];
        if (c >= 0 && c < cols && left.delete(j)) todo.push(j);
      }
    }
    return sum + 1000 * (pieces - 1); // a break is far worse than a knot too many
  }

  /**
   * cells: the knot map, changed in place. picture: as for keepLines. widthOf(v, width) may set the
   * number of knots for a line of colour v, e.g. one chosen by hand. Returns the lines with their widths.
   */
  function evenLines(cells, cols, rows, picture, widthOf = () => 0, isStroke = () => false, centreOf = () => null) {
    const { labels, w, h, x0, y0, cw, ch } = picture, lines = findLines(picture);
    const cellAt = i => {
      const c = Math.floor((i % w + 0.5 - x0) / cw), r = Math.floor((Math.floor(i / w) + 0.5 - y0) / ch);
      return c >= 0 && r >= 0 && c < cols && r < rows ? r * cols + c : -1;
    };
    // Lines of one colour and about the same width are the same line to the eye: they get one width between them.
    const alike = line => lines.filter(l => l.v === line.v && Math.max(l.width, line.width) < 1.35 * Math.min(l.width, line.width));
    const left = new Set(lines);
    while (left.size) {
      const group = [...left].map(l => alike(l).filter(o => left.has(o))).sort((a, b) => b.length - a.length)[0];
      const widths = group.map(l => l.width).sort((a, b) => a - b), width = quantile(widths, 0.5);
      for (const l of group) { l.knots = widthOf(l.v, l.width) || Math.max(1, Math.round(width)); left.delete(l); }
    }
    for (const line of lines) {
      line.covers = new Set(line.area.map(cellAt).filter(i => i >= 0));
      // Real outlines were drawn from their own path, which is better than tracing them.
      const shown = [...line.covers].filter(i => cells[i] === line.v);
      line.exact = shown.filter(isStroke).length > 0.5 * shown.length;
      const votes = new Map();
      for (const i of shown) { const c = centreOf(i); if (c) votes.set(c, (votes.get(c) || 0) + 1); }
      line.centre = [...votes].filter(([, k]) => k > 0.9 * shown.length).map(([c]) => c)[0];
    }
    // Outlines first, then whatever lies against a line that is already drawn, so a stack of bands is
    // built up from its outline and no band is squeezed by the next.
    const around = i => [i, i - cols, i + cols, i % cols ? i - 1 : i, i % cols < cols - 1 ? i + 1 : i];
    const holds = Array.from({ length: cells.length }, () => []);
    lines.forEach(l => { for (const i of l.covers) holds[i].push(l); });
    for (const l of lines) {
      l.beside = new Map();
      for (const i of l.covers) for (const o of new Set(around(i).flatMap(j => holds[j] || []))) if (o !== l) l.beside.set(o, (l.beside.get(o) || 0) + 1);
    }
    const todo = lines.filter(l => !l.exact).sort((a, b) => a.width - b.width), drawn = lines.filter(l => l.exact), owner = new Int32Array(cells.length).fill(-1);
    while (todo.length) {
      const k = Math.max(0, todo.findIndex(l => drawn.some(d => l.beside.has(d))));
      drawn.push(todo.splice(k, 1)[0]);
    }
    drawn.forEach((line, id) => {
      const n = line.knots, free = i => owner[i] < 0;
      const old = new Set([...line.covers].filter(i => cells[i] === line.v && free(i))), was = faults(old, n, cols);
      if (line.exact || !old.size || was <= 0.02 * old.size) { // already even
        line.at = old;
        for (const i of old) owner[i] = id;
        return;
      }
      // Build up from the drawn line it runs along the most.
      const base = drawn.indexOf([...line.beside].filter(([o]) => drawn.indexOf(o) < id).sort((a, b) => b[1] - a[1]).map(([o]) => o)[0]);
      const lean = base >= 0 && line.beside.get(drawn[base]) > 0.5 * line.covers.size ? (c, r, sideways) => {
        const taken = k => { const x = sideways ? c : c + k, y = sideways ? r + k : r; return x >= 0 && y >= 0 && x < cols && y < rows && owner[y * cols + x] === base; };
        if (taken(0) !== taken(n - 1)) return taken(0) ? (taken(1) ? 2 : 1) : n > 1 && taken(n - 2) ? -2 : -1;
        if (taken(0) || taken(-1) || taken(n)) return 0;
        return taken(-2) ? -1 : taken(n + 1) ? 1 : 0;
      } : null;
      line.at = new Set();
      for (const path of line.paths) {
        for (const i of drawPath(smooth(path, picture, line.width), path.closed, n, cols, rows, lean)) if (free(i)) line.at.add(i);
      }
      if (line.centre) line.at = mirrored(line.at, line.centre, cols, rows, free);
      if (n === 1 && !line.centre) {
        // Where paths meet, drop knots the line can do without.
        for (const i of [...line.at]) {
          const c = i % cols, on = k => c + DX[k] >= 0 && c + DX[k] < cols && line.at.has(i + DY[k] * cols + DX[k]);
          const s = spare(on);
          if (!s.end && s.parts === 1) line.at.delete(i);
        }
      }
      if (faults(line.at, n, cols) >= was) line.at = old; // no better: leave it as it was
      for (const i of line.at) owner[i] = id;
    });
    // Knots that showed a line but are no longer on it go to what lies beside it there.
    const share = (i, not) => {
      const c = i % cols, r = (i - c) / cols;
      for (let m = 0; m < 3; m++) {
        const found = new Map();
        for (let y = Math.max(0, Math.round(y0 + (r - m / 2) * ch)); y < Math.min(h, y0 + (r + 1 + m / 2) * ch); y++) {
          for (let x = Math.max(0, Math.round(x0 + (c - m / 2) * cw)); x < Math.min(w, x0 + (c + 1 + m / 2) * cw); x++) {
            const v = labels[y * w + x];
            if (!not.has(v)) found.set(v, (found.get(v) || 0) + 1);
          }
        }
        if (found.size) return [...found].sort((a, b) => b[1] - a[1])[0][0];
      }
      return cells[i];
    };
    const next = cells.slice();
    drawn.forEach(line => {
      for (const i of line.at) next[i] = line.v;
      for (const i of line.covers) if (owner[i] < 0 && cells[i] === line.v) {
        const not = new Set(drawn.filter(l => l.covers.has(i)).map(l => l.v));
        next[i] = share(i, not);
      }
    });
    // Moving a line can leave a knot or two of a fill stranded on its far side.
    const seen = new Uint8Array(next.length);
    next.forEach((v, s) => {
      if (seen[s] || owner[s] >= 0) return;
      const part = [s], edge = new Map();
      let touches = false, moved = false;
      seen[s] = 1;
      for (const i of part) {
        for (const j of around(i)) {
          if (j === i || j < 0 || j >= next.length) continue;
          if (owner[j] < 0 && next[j] === v) { if (!seen[j]) { seen[j] = 1; part.push(j); } } else if (owner[j] < 0) edge.set(next[j], (edge.get(next[j]) || 0) + 1);
          if (owner[j] >= 0) touches = true;
        }
        if (cells[i] !== v || holds[i].length) moved = true;
      }
      if (part.length > 2 || !touches || !moved || part.some(isStroke)) return;
      // A thin line running diagonally touches itself only at the corners; that is not a stray knot.
      const inPart = new Set(part);
      if (v && part.some(i => DX.some((dx, k) => { const c = i % cols + dx, j = i + DY[k] * cols + dx; return c >= 0 && c < cols && next[j] === v && !inPart.has(j); }))) return;
      // Shut in by lines on all sides, it is a pinhole: the widest of them takes it.
      const walls = part.flatMap(around).filter(j => j >= 0 && owner[j] >= 0).map(j => drawn[owner[j]]);
      const to = edge.size ? [...edge].sort((a, b) => b[1] - a[1])[0][0] : walls.sort((a, b) => b.width - a.width)[0].v;
      for (const i of part) next[i] = to;
    });
    cells.set(next);
    return drawn.map(({ v, width, knots, at, exact }) => ({ v, width, knots, at, exact }));
  }

  /** Knots of an outline n knots wide along a path given as [x0, y0, x1, y1, ...] in knots. */
  function strokePath({ pts, closed }, n, cols, rows) {
    const points = [], m = pts.length / 2;
    for (let k = 0; k < (closed ? m : m - 1); k++) {
      const j = (k + 1) % m, dx = pts[2 * j] - pts[2 * k], dy = pts[2 * j + 1] - pts[2 * k + 1], parts = Math.ceil(Math.hypot(dx, dy) * 8);
      for (let p = 0; p < parts; p++) points.push([pts[2 * k] + dx * p / parts, pts[2 * k + 1] + dy * p / parts]);
    }
    points.push(closed && points.length ? points[0] : [pts[2 * m - 2], pts[2 * m - 1]]);
    return drawPath(points, closed, n, cols, rows, null);
  }

  root.KnotLines.evenLines = evenLines;
  root.KnotLines.strokePath = strokePath;
  root.KnotLines.lineFaults = faults;
  root.KnotLines.findLines = findLines;
})(typeof globalThis !== 'undefined' ? globalThis : this);
