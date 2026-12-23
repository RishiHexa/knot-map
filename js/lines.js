/* Keeps every thin line unbroken, however the drawing was built.
 *
 * It looks only at the finished picture: find the parts of each colour that are about a knot wide or
 * less, trace the middle of them, and make sure the knots along that trace are joined up.
 * No DOM, so it also runs in Node. */
(function (root) {
  'use strict';
  // Neighbours clockwise from east.
  const DX = [1, 1, 0, -1, -1, -1, 0, 1], DY = [0, 1, 1, 1, 0, -1, -1, -1];

  /**
   * Can a spot be given up without separating its neighbours? on(k) tells if neighbour k is the same.
   * Ends of lines are kept: they touch one neighbour, or two that are side by side.
   */
  function spare(on) {
    let count = 0, parts = 0, pair = false;
    for (let k = 0; k < 8; k++) if (on(k)) { count++; pair ||= on((k + 1) % 8); }
    for (let k = 0; k < 8; k += 2) if (!on(k) && (on(k + 1) || on((k + 2) % 8))) parts++;
    return { count, parts, end: count < 2 || (count === 2 && pair) };
  }

  // The same answer for every combination of neighbours: may a pixel with these neighbours be peeled off?
  const PEEL = Uint8Array.from({ length: 256 }, (_, bits) => {
    const s = spare(k => (bits >> k & 1) === 1);
    return !s.end && s.parts === 1 ? 1 : 0;
  });

  /** For each pixel, the length of the shortest straight run of its colour through it; 255 if over the limit. */
  function thickness(labels, w, h, limit) {
    const thick = new Uint8Array(w * h).fill(255);
    for (const [dx, dy, unit] of [[1, 0, 1], [0, 1, 1], [1, 1, Math.SQRT2], [-1, 1, Math.SQRT2]]) {
      const step = dy * w + dx, most = Math.ceil((limit + 1) / unit);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = y * w + x, v = labels[i], px = x - dx, py = y - dy;
        if (!v || (px >= 0 && px < w && py >= 0 && labels[i - step] === v)) continue; // not where a run starts
        let n = 1;
        for (let X = x + dx, Y = y + dy, j = i + step; n <= most && X >= 0 && X < w && Y < h && labels[j] === v; X += dx, Y += dy, j += step) n++;
        if (n > most) continue;
        const size = Math.min(255, Math.round(n * unit));
        for (let k = 0, j = i; k < n && size < 255; k++, j += step) if (size < thick[j]) thick[j] = size;
      }
    }
    return thick;
  }

  /** Thin the narrow parts of every colour to a one-pixel trace. Returns 1 where the trace runs. */
  function trace(labels, thick, w, h, limit) {
    const alive = new Uint8Array(w * h); // 1 = narrow, may be thinned; 2 = wide, stays
    let list = [];
    for (let i = 0; i < labels.length; i++) if (labels[i]) {
      alive[i] = thick[i] <= limit ? 1 : 2;
      if (alive[i] === 1) list.push(i);
    }
    // Peel from the outside in, one layer at a time, so the trace ends up in the middle.
    const steps = DX.map((dx, k) => DY[k] * w + dx);
    const around = i => {
      const v = labels[i], x = i % w, rim = x === 0 || x === w - 1 || i < w || i >= labels.length - w;
      let bits = 0;
      for (let k = 0; k < 8; k++) {
        const j = i + steps[k];
        if (rim && (x + DX[k] < 0 || x + DX[k] >= w || j < 0 || j >= labels.length)) continue;
        if (alive[j] && labels[j] === v) bits |= 1 << k;
      }
      return bits;
    };
    const edge = new Int32Array(list.length);
    for (let changed = true; changed;) {
      changed = false;
      for (const side of [0, 4, 2, 6]) {
        let n = 0;
        for (const i of list) if (alive[i] && !(around(i) >> side & 1)) edge[n++] = i;
        for (let k = 0; k < n; k++) if (PEEL[around(edge[k])]) { alive[edge[k]] = 0; changed = true; }
      }
      if (changed) list = list.filter(i => alive[i]);
    }
    return alive;
  }

  /** Number the separate pieces of the listed colours inside a window. ids is 0 where there is none. */
  function pieces(grid, stride, x0, y0, w, h, colours) {
    const ids = new Int32Array(w * h), stack = [], list = [null];
    for (let s = 0; s < ids.length; s++) {
      const v = grid[(y0 + (s / w | 0)) * stride + x0 + s % w];
      if (ids[s] || !colours.includes(v)) continue;
      const id = list.length;
      let size = 0;
      ids[s] = id; stack.push(s);
      while (stack.length) {
        const i = stack.pop(), x = i % w, y = (i - x) / w;
        size++;
        for (let k = 0; k < 8; k++) {
          const X = x + DX[k], Y = y + DY[k], j = Y * w + X;
          if (X >= 0 && Y >= 0 && X < w && Y < h && !ids[j] && grid[(y0 + Y) * stride + x0 + X] === v) { ids[j] = id; stack.push(j); }
        }
      }
      list.push({ v, size });
    }
    return { ids, list };
  }

  /**
   * cells: the knot map, changed in place. labels: the finished picture, w x h, using the same
   * colour numbers as cells. x0, y0, cw, ch: where the knots lie on the picture, in its pixels.
   */
  function keepLines(cells, cols, rows, { labels, w, h, x0, y0, cw, ch }, colours) {
    const limit = Math.min(254, Math.max(1, 1.5 * Math.sqrt(cw * ch))), thick = thickness(labels, w, h, limit);
    const mark = trace(labels, thick, w, h, limit);
    const cover = new Map(); // "colour at knot" -> number of pixels; only for knots a trace passes through
    const total = new Float64Array(colours + 1), narrow = new Float64Array(colours + 1);
    const wanted = Array.from({ length: colours + 1 }, () => new Set());
    const colOf = Int32Array.from({ length: w }, (_, x) => Math.floor((x + 0.5 - x0) / cw));
    for (let y = 0; y < h; y++) {
      const r = Math.floor((y + 0.5 - y0) / ch);
      if (r < 0 || r >= rows) continue;
      for (let x = 0; x < w; x++) {
        const i = y * w + x, v = labels[i], c = colOf[x];
        if (!v || c < 0 || c >= cols) continue;
        total[v]++;
        if (thick[i] > limit) continue;
        narrow[v]++;
        const at = r * cols + c, key = at * (colours + 1) + v;
        cover.set(key, (cover.get(key) || 0) + 1);
        if (mark[i] === 1) wanted[v].add(at);
      }
    }
    // A colour used mostly for thin lines is an outline. Outlines go last, so they have the final say.
    const lineness = Array.from(total, (t, v) => t ? narrow[v] / t : 0);
    const order = [...lineness.keys()].filter(v => v && wanted[v].size).sort((a, b) => lineness[a] - lineness[b]);
    const near = (i, k) => {
      const c = i % cols + DX[k], j = i + DY[k] * cols + DX[k];
      return c >= 0 && c < cols && j >= 0 && j < cells.length ? j : -1;
    };

    const rowOf = Int32Array.from({ length: h }, (_, y) => Math.floor((y + 0.5 - y0) / ch));
    /** The part of the picture and of the knots around some knots, with the pieces of the given colours. */
    const look = (group, margin, touched) => {
      let c0 = cols, c1 = 0, r0 = rows, r1 = 0;
      for (const i of group) {
        const c = i % cols, r = (i - c) / cols;
        c0 = Math.min(c0, c); c1 = Math.max(c1, c); r0 = Math.min(r0, r); r1 = Math.max(r1, r);
      }
      c0 = Math.max(0, c0 - margin); r0 = Math.max(0, r0 - margin);
      const W = Math.min(cols, c1 + margin + 1) - c0, H = Math.min(rows, r1 + margin + 1) - r0;
      const px = Math.max(0, Math.round(x0 + c0 * cw)), py = Math.max(0, Math.round(y0 + r0 * ch));
      const pw = Math.min(w, Math.round(x0 + (c0 + W) * cw)) - px, ph = Math.min(h, Math.round(y0 + (r0 + H) * ch)) - py;
      const art = pieces(labels, w, px, py, pw, ph, touched);
      /** Pieces of knots now, each with the piece of the picture that it shows. */
      const now = () => {
        const knots = pieces(cells, cols, c0, r0, W, H, touched), n = art.list.length, votes = new Int32Array(knots.list.length * n);
        for (let y = 0; y < ph; y++) {
          const r = rowOf[py + y] - r0;
          if (r < 0 || r >= H) continue;
          for (let x = 0; x < pw; x++) {
            const a = art.ids[y * pw + x], c = colOf[px + x] - c0;
            if (!a || c < 0 || c >= W) continue;
            const q = knots.ids[r * W + c];
            if (q && knots.list[q].v === art.list[a].v) votes[q * n + a]++;
          }
        }
        const shows = knots.list.map((_, q) => {
          let best = 0;
          for (let a = 1; a < n; a++) if (votes[q * n + a] > (best ? votes[q * n + best] : 0)) best = a;
          return best;
        });
        return { ...knots, shows };
      };
      /** Breaks, plus pieces of the picture that are missing or run into another. */
      const faults = () => {
        const { shows } = now(), times = new Map();
        let sum = 0;
        for (let q = 1; q < shows.length; q++) if (shows[q]) { if (times.has(shows[q])) sum++; times.set(shows[q], 1); }
        art.list.forEach((a, k) => { if (a && a.size >= cw * ch && !times.has(k)) sum++; });
        return sum;
      };
      return { c0, r0, W, H, now, faults };
    };
    /** Give these knots to colour v if that leaves fewer faults. */
    const improve = (group, v) => {
      // Never cut a finer line. A small ring cut once is still one piece, so this is checked knot by knot.
      for (const i of group) {
        const u = cells[i];
        if (u && lineness[u] > lineness[v] && spare(k => { const j = near(i, k); return j >= 0 && cells[j] === u; }).parts > 1) return false;
      }
      const held = group.map(i => cells[i]), seen = look(group, 3, [v, ...new Set(held.filter(Boolean))]);
      const before = seen.faults();
      for (const i of group) cells[i] = v;
      if (seen.faults() < before) return true;
      group.forEach((i, k) => { cells[i] = held[k]; });
      return false;
    };

    /** Find two pieces of a line near knot `at` that should be one, and join them by the best short way. */
    const mend = (at, v) => {
      const x = at % cols, y = (at - x) / cols, l = Math.max(0, x - 4), t = Math.max(0, y - 4);
      if (pieces(cells, cols, l, t, Math.min(cols, x + 5) - l, Math.min(rows, y + 5) - t, [v]).list.length < 3) return false;
      const seen = look([at], 4, [v]), { c0, r0, W, H } = seen, { ids, list, shows } = seen.now();
      const amount = i => Math.min(1, (cover.get(i * (colours + 1) + v) || 0) / (cw * ch) * 2);
      const tries = [];
      for (let q = 1; q < list.length; q++) {
        if (!shows[q] || !shows.some((a, o) => o > q && a === shows[q])) continue;
        // Cheapest way over knots that are not v; knots holding some of the line cost less.
        const cost = new Float64Array(W * H).fill(Infinity), from = new Int32Array(W * H).fill(-1), open = [];
        ids.forEach((id, i) => { if (id === q) { cost[i] = 0; open.push(i); } });
        while (open.length) {
          let b = 0;
          for (let k = 1; k < open.length; k++) if (cost[open[k]] < cost[open[b]]) b = k;
          const i = open[b], x = i % W, y = (i - x) / W;
          open[b] = open[open.length - 1]; open.pop();
          if (ids[i] && ids[i] !== q) {
            if (shows[ids[i]] !== shows[q]) continue;
            const way = [];
            for (let j = from[i]; j >= 0 && !ids[j]; j = from[j]) way.push((r0 + (j / W | 0)) * cols + c0 + j % W);
            tries.push({ way, cost: cost[i] });
            continue;
          }
          for (let k = 0; k < 8; k++) {
            const X = x + DX[k], Y = y + DY[k], j = Y * W + X;
            if (X < 0 || Y < 0 || X >= W || Y >= H || ids[j] === q) continue;
            const to = cost[i] + (ids[j] ? 0 : 2 - amount((r0 + Y) * cols + c0 + X)) + (k % 2 ? 0.01 : 0);
            if (to < cost[j] - 1e-9 && to < 7) { if (cost[j] === Infinity) open.push(j); cost[j] = to; from[j] = i; }
          }
        }
      }
      tries.sort((a, b) => a.cost - b.cost);
      return tries.some(({ way }) => way.length > 0 && improve(way, v));
    };

    for (const v of order) {
      const maybe = new Set();
      for (const i of wanted[v]) {
        const held = cells[i];
        if (held === v) continue;
        if (held && lineness[held] >= lineness[v] && wanted[held].has(i)) continue; // another outline needs it
        maybe.add(i);
      }
      const on = j => j >= 0 && (cells[j] === v || maybe.has(j));
      const amount = i => cover.get(i * (colours + 1) + v) || 0;
      // Drop every knot the line can do without, starting with those that hold least of it.
      let list = [...maybe].sort((a, b) => amount(a) - amount(b));
      for (let changed = true; changed;) {
        changed = false;
        for (const i of list) {
          const s = spare(k => on(near(i, k)));
          if (!s.end && s.parts <= 1) { maybe.delete(i); changed = true; }
        }
        if (changed) list = list.filter(i => maybe.has(i));
      }
      // A loose end beside knots of the same colour joins nothing.
      for (const i of list) {
        let knots = 0, more = 0;
        for (let k = 0; k < 8; k++) { const j = near(i, k); if (j >= 0) { if (cells[j] === v) knots++; else if (maybe.has(j)) more++; } }
        if (knots && !more && spare(k => on(near(i, k))).parts <= 1) maybe.delete(i);
      }
      // A repair must not break something else, so each one is kept only if it leaves fewer faults.
      for (const start of maybe) {
        if (cells[start] === v) continue;
        const group = [start], seen = new Set(group);
        for (const i of group) for (let k = 0; k < 8; k++) {
          const j = near(i, k);
          if (maybe.has(j) && !seen.has(j) && cells[j] !== v) { seen.add(j); group.push(j); }
        }
        if (!improve(group, v)) for (const i of group) maybe.delete(i);
      }
    }
    // Whatever is still broken gets its own repair. Joining one line can disturb another, so go round again.
    for (let round = 0, again = true; again && round < 3; round++) {
      again = false;
      for (const v of order) for (const i of wanted[v]) if (cells[i] !== v && mend(i, v)) again = true;
    }
    // Where two shapes share an edge, a hairline of what lies below can leave a lone knot. Give it to its surroundings.
    cells.forEach((v, i) => {
      if (!v) return;
      for (let k = 0; k < 8; k++) { const j = near(i, k); if (j >= 0 && cells[j] === v) return; }
      const c = i % cols, r = (i - c) / cols, found = new Map();
      let all = 0;
      for (let y = Math.max(0, Math.ceil(y0 + r * ch - 0.5)); y < h && rowOf[y] === r; y++) {
        for (let x = Math.max(0, Math.ceil(x0 + c * cw - 0.5)); x < w && colOf[x] === c; x++) {
          const a = labels[y * w + x];
          found.set(a, (found.get(a) || 0) + 1); all++;
        }
      }
      if (all && (found.get(v) || 0) < 0.15 * all) cells[i] = [...found].sort((a, b) => b[1] - a[1])[0][0];
    });
  }

  root.KnotLines = { keepLines, DX, DY, spare, thickness, trace };
})(typeof globalThis !== 'undefined' ? globalThis : this);
