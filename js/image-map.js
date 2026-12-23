/* Turns a pixel image (PNG, JPG...) into a knot map. No DOM, so it also runs in Node.
 *
 * Flat artwork and photos need different treatment. In artwork every pixel belongs to one of a few
 * solid colours, and thin outlines must survive. In a photo, each knot takes the average of its area.
 */
(function (root) {
  'use strict';
  if (!root.KnotLines && typeof require === 'function') require('./lines.js'); // Node; the page loads it itself
  const MAX_COLOURS = 32;

  function oklab(r, g, b) {
    const f = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    r = f(r); g = f(g); b = f(b);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
  }
  const gap2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
  const hex = c => '#' + c.map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
  const bin = (d, i) => d[i] >> 3 << 10 | d[i + 1] >> 3 << 5 | d[i + 2] >> 3;

  /**
   * Undo soft edges: a pixel whose colour is a mix of the two colours either side of it takes the
   * nearer of the two. A thin line is darker or lighter than both its sides, so it is left alone.
   */
  function sharpen(src, w, h) {
    const out = src.slice(), reach = 2;
    for (let y = reach; y < h - reach; y++) for (let x = reach; x < w - reach; x++) {
      const p = (y * w + x) * 4;
      let best = 30 * 30, pick = -1;
      for (const step of [1, w, w + 1, w - 1]) {
        const a = p - step * reach * 4, b = p + step * reach * 4;
        const ex = src[b] - src[a], ey = src[b + 1] - src[a + 1], ez = src[b + 2] - src[a + 2];
        const len = ex * ex + ey * ey + ez * ez;
        if (len <= best) continue;
        const qx = src[p] - src[a], qy = src[p + 1] - src[a + 1], qz = src[p + 2] - src[a + 2];
        const t = (qx * ex + qy * ey + qz * ez) / len;
        if (t < 0.04 || t > 0.96) continue;
        const stray = (qx - t * ex) ** 2 + (qy - t * ey) ** 2 + (qz - t * ez) ** 2;
        if (stray > len * 0.03 + 60) continue;
        best = len; pick = t < 0.5 ? a : b;
      }
      if (pick >= 0) for (let k = 0; k < 4; k++) out[p + k] = src[pick + k];
    }
    return out;
  }

  /** Group the colours of an image, most common first. */
  function groupColours(data, w, radius) {
    const inner = new Float64Array(32768), row = 4 * w;
    const same = (i, j) => j >= 0 && j < data.length && Math.abs(data[i] - data[j]) < 12
      && Math.abs(data[i + 1] - data[j + 1]) < 12 && Math.abs(data[i + 2] - data[j + 2]) < 12;
    const n = new Float64Array(32768), sum = new Float64Array(32768 * 3);
    let total = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 128) continue;
      const b = bin(data, i);
      n[b]++; total++;
      if (same(i, i - 4) && same(i, i + 4) && same(i, i - row) && same(i, i + row)) inner[b]++;
      sum[3 * b] += data[i]; sum[3 * b + 1] += data[i + 1]; sum[3 * b + 2] += data[i + 2];
    }
    const bins = [];
    for (let b = 0; b < 32768; b++) if (n[b]) {
      const rgb = [sum[3 * b] / n[b], sum[3 * b + 1] / n[b], sum[3 * b + 2] / n[b]];
      bins.push({ b, n: n[b], inner: inner[b], rgb, lab: oklab(...rgb) });
    }
    bins.sort((p, q) => q.n - p.n);
    const groups = [];
    for (const c of bins) {
      let near = null, best = radius * radius;
      for (const g of groups) { const d = gap2(g.seed, c.lab); if (d < best) { best = d; near = g; } }
      if (near) { near.n += c.n; near.inner += c.inner; }
      else if (groups.length < 400) groups.push({ seed: c.lab, rgb: c.rgb, n: c.n, inner: c.inner });
    }
    groups.sort((p, q) => q.n - p.n);
    return { bins, groups, total };
  }

  /** rgba: pixel data, w * h * 4. */
  function analyse(rgba, w, h) {
    const sharp = sharpen(sharpen(rgba, w, h), w, h);
    const found = groupColours(sharp, w, 0.022);
    if (!found.total) throw new Error('This image is completely transparent. Choose one with visible artwork.');
    const solid = found.groups.filter(g => g.n >= found.total * 0.0006).slice(0, MAX_COLOURS);
    const flat = solid.reduce((t, g) => t + g.n, 0) >= found.total * 0.93;
    const real = flat ? dropFringes(sharp, w, h, found.bins, solid) : solid;
    const state = {
      w, h, flat, data: flat ? sharp : rgba, groups: flat ? found : groupColours(rgba, w, 0.03),
      real, autoColours: flat ? real.length : 16,
    };
    setColours(state, state.autoColours);
    state.bounds = findBounds(state);
    return state;
  }

  /**
   * Where two colours meet, leftovers form thin fringes. A fringe has no solid area and runs right
   * beside a larger, similar colour. A thin outline may resemble another colour, but not touch it.
   */
  function dropFringes(data, w, h, bins, groups) {
    const size = groups.length, groupOf = new Uint8Array(32768).fill(255);
    for (const c of bins) {
      let best = 0.03 ** 2;
      groups.forEach((g, k) => { const d = gap2(g.seed, c.lab); if (d < best) { best = d; groupOf[c.b] = k; } });
    }
    const solid = groups.map(g => g.inner > g.n * 0.3);
    const of = new Uint8Array(w * h), beside = new Float64Array(size * size), seen = new Float64Array(size);
    for (let i = 0; i < of.length; i++) of[i] = data[4 * i + 3] < 128 ? 255 : groupOf[bin(data, 4 * i)];
    for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
      const i = y * w + x, g = of[i];
      if (g === 255 || solid[g]) continue;
      seen[g]++;
      let found = 0; // one bit per neighbouring group
      for (const step of [1, w, w + 1, w - 1]) for (const n of [1, 2]) {
        for (const o of [of[i + n * step], of[i - n * step]]) if (o !== 255) found |= 1 << o;
      }
      for (let o = 0; o < size; o++) if (o !== g && found >>> o & 1) beside[g * size + o]++;
    }
    const kept = [];
    groups.forEach((g, k) => { // largest first
      const fringe = !solid[k] && kept.some(o => gap2(groups[o].seed, g.seed) < 0.1 ** 2 && beside[k * size + o] > seen[k] * 0.5);
      if (!fringe) kept.push(k);
    });
    return kept.map(k => groups[k]);
  }

  /** Reduce the image to `count` yarn colours. */
  function setColours(state, count) {
    const { bins, groups, total } = state.groups;
    const start = state.flat && count <= state.real.length ? state.real
      : groups.slice(0, 200).filter((g, i) => i < count || g.n > total * 0.0005);
    const set = start
      .map(g => ({ lab: g.seed.slice(), n: g.n }));
    while (set.length > count) { // join the two groups whose merging changes the picture least
      let best = Infinity, p = 0, q = 1;
      for (let i = 0; i < set.length; i++) for (let j = i + 1; j < set.length; j++) {
        const cost = gap2(set[i].lab, set[j].lab) * set[i].n * set[j].n / (set[i].n + set[j].n);
        if (cost < best) { best = cost; p = i; q = j; }
      }
      const a = set[p], b = set[q], n = a.n + b.n;
      a.lab = a.lab.map((v, k) => (v * a.n + b.lab[k] * b.n) / n);
      a.n = n;
      set.splice(q, 1);
    }
    const nearest = lab => {
      let k = 0, best = Infinity;
      for (let i = 0; i < set.length; i++) { const d = gap2(set[i].lab, lab); if (d < best) { best = d; k = i; } }
      return k;
    };
    for (let round = 0; round < (state.flat ? 1 : 8); round++) {
      for (const s of set) { s.sum = [0, 0, 0]; s.rgb = [0, 0, 0]; s.n = 0; s.top = null; }
      for (const c of bins) {
        const s = set[c.k = nearest(c.lab)];
        s.n += c.n;
        s.top ||= c; // bins are sorted, so the first is the most common shade
        for (let i = 0; i < 3; i++) { s.sum[i] += c.lab[i] * c.n; s.rgb[i] += c.rgb[i] * c.n; }
      }
      if (!state.flat) for (const s of set) if (s.n) s.lab = s.sum.map(v => v / s.n);
    }
    const lookup = new Uint8Array(32768);
    for (const c of bins) lookup[c.b] = c.k + 1;
    state.labs = set.map(s => s.lab);
    // Artwork keeps its exact shade; a photo has none, so it gets the average.
    state.palette = set.map(s => hex(!s.n ? [128, 128, 128] : state.flat ? s.top.rgb : s.rgb.map(v => v / s.n)));
    const { data, w, h } = state, labels = state.labels = new Uint8Array(w * h); // 0 = transparent
    for (let i = 0; i < labels.length; i++) if (data[4 * i + 3] >= 128) labels[i] = lookup[bin(data, 4 * i)];
    if (state.flat) measureRuns(state);
  }

  /** For each pixel, how thin and how long its patch of colour is, over four directions. */
  function measureRuns(state) {
    const { w, h, labels } = state;
    const thick = state.thick = new Uint16Array(w * h).fill(65535), long = state.long = new Uint16Array(w * h);
    for (const [dx, dy, unit] of [[1, 0, 1], [0, 1, 1], [1, 1, Math.SQRT2], [-1, 1, Math.SQRT2]]) {
      const step = dy * w + dx;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const px = x - dx, py = y - dy, i = y * w + x;
        if (px >= 0 && px < w && py >= 0 && labels[i - step] === labels[i]) continue; // not where a run starts
        let n = 1;
        for (let X = x + dx, Y = y + dy; X >= 0 && X < w && Y < h && labels[Y * w + X] === labels[i]; X += dx, Y += dy) n++;
        const size = Math.max(1, Math.round(n * unit));
        for (let k = 0, j = i; k < n; k++, j += step) {
          if (size < thick[j]) thick[j] = size;
          if (size > long[j]) long[j] = Math.min(65535, size);
        }
      }
    }
  }

  /** The area left after removing a transparent or single-colour margin. */
  function findBounds({ w, h, labels }) {
    const corner = labels[0];
    if ([w - 1, (h - 1) * w, h * w - 1].some(i => labels[i] !== corner)) return null;
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (labels[y * w + x] !== corner) {
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      y1 = y;
    }
    return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  }

  /** A knot unlike all eight neighbours is a leftover of the image, not a detail that can be woven. */
  function clearSpecks(cells, cols, rows) {
    for (let r = 1; r < rows - 1; r++) for (let c = 1; c < cols - 1; c++) {
      const i = r * cols + c;
      const ring = [1, cols + 1, cols, cols - 1, -1, -cols - 1, -cols, 1 - cols].map(d => cells[i + d]);
      if (ring.includes(cells[i])) continue;
      const sides = [ring[0], ring[2], ring[4], ring[6]];
      const common = sides.find(v => sides.filter(o => o === v).length > 1);
      cells[i] = common === undefined ? sides[0] : common;
    }
  }

  /** Same result shape as KnotEngine.makeKnotMap. */
  function makeImageMap(state, { area, cols, knotHeight = 1 }) {
    const { w, h, flat, data, labels, thick, long, palette, labs } = state;
    const cellW = area.w / cols, cellH = cellW * knotHeight;
    const rows = Math.max(1, Math.ceil(area.h / cellH - 1e-6));
    const y0 = area.y - (rows * cellH - area.h) / 2;
    const cells = new Uint16Array(cols * rows), counts = new Array(palette.length + 1).fill(0);
    const knot = Math.sqrt(cellW * cellH), tally = new Float64Array(palette.length + 1);
    // Pixels whose centre lies in the knot, or the one under the knot's centre if it is smaller than a pixel.
    const span = (from, size, limit) => {
      let a = Math.ceil(from - 0.5), b = Math.ceil(from + size - 0.5);
      if (b <= a) { a = Math.floor(from + size / 2); b = a + 1; }
      return [Math.max(0, a), Math.min(limit, b)];
    };
    const xs = Array.from({ length: cols }, (_, c) => span(area.x + c * cellW, cellW, w));
    for (let r = 0; r < rows; r++) {
      const [ya, yb] = span(y0 + r * cellH, cellH, h);
      for (let c = 0; c < cols; c++) {
        const [xa, xb] = xs[c];
        let pick = 0;
        if (flat) {
          tally.fill(0);
          for (let y = ya; y < yb; y++) for (let x = xa; x < xb; x++) {
            const i = y * w + x;
            let weight = 1;
            // A line thinner than a knot would lose every vote, so its pixels count for more.
            if (thick[i] < knot && long[i] > 1.5 * knot) weight = Math.min(4, 1.25 * knot / thick[i]);
            tally[labels[i]] += weight;
          }
          for (let k = 1; k < tally.length; k++) if (tally[k] > tally[pick]) pick = k;
        } else {
          let R = 0, G = 0, B = 0, n = 0, all = 0;
          for (let y = ya; y < yb; y++) for (let x = xa; x < xb; x++) {
            const i = (y * w + x) * 4;
            all++;
            if (data[i + 3] < 128) continue;
            R += data[i]; G += data[i + 1]; B += data[i + 2]; n++;
          }
          if (n && n * 2 >= all) {
            const lab = oklab(R / n, G / n, B / n);
            let best = Infinity;
            for (let k = 0; k < labs.length; k++) { const d = gap2(labs[k], lab); if (d < best) { best = d; pick = k + 1; } }
          }
        }
        cells[r * cols + c] = pick;
      }
    }
    if (flat) {
      clearSpecks(cells, cols, rows);
      KnotLines.keepLines(cells, cols, rows, { labels, w, h, x0: area.x, y0, cw: cellW, ch: cellH }, palette.length);
    }
    for (const v of cells) counts[v]++;
    return { cols, rows, x: area.x, y: y0, cellW, cellH, cells, palette, counts, outlines: [], lostFills: 0 };
  }

  root.KnotImage = { analyse, setColours, makeImageMap, MAX_COLOURS };
})(typeof globalThis !== 'undefined' ? globalThis : this);
