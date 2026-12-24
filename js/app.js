(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const newStyles = () => ({ looks: {}, outlines: {}, tips: {} });
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  let drawing = null;   // { name, page, notes, image, bitmap } plus shapes (SVG) or pixels (PNG, JPG...)
  let map = null;       // knot map of the chosen quality
  let widths = {};      // outline widths set by hand, kept separately for each quality
  let styles = newStyles(); // variants, corners, line styles and priorities; the same for every quality
  let tips = [];        // corners of the drawing that can be clicked: { ids, x, y }
  let inches = 12;      // finished width of the piece
  let quality = 10;     // knots per inch
  let ground = '#ffffff';
  let hover = null;     // artwork point under the cursor

  // A view is { x, y, scale }: the artwork point at the pane centre, and CSS pixels per artwork unit.
  const makePane = canvas => ({ canvas, ctx: canvas.getContext('2d'), view: { x: 0, y: 0, scale: 1 } });
  const sourcePane = makePane($('source'));
  // One pane per quality: { q, map, bitmap (one pixel per knot), stale (needs building) }.
  const knotPanes = [8, 9, 10, 11, 12, 13, 14].map(q => {
    const canvas = el('canvas', { tabIndex: 0 });
    canvas.setAttribute('aria-label', `Knot map at ${q} knots per inch. Drag or use arrow keys to move, plus and minus to zoom, 0 to fit.`);
    const size = el('span'), warn = el('span', { className: 'warn' }), pick = el('button', { type: 'button', className: 'pick', textContent: `${q} per inch`, title: 'Show the outlines and yarns of this quality' });
    pick.onclick = () => choose(q);
    const section = el('section', { className: 'pane' }, el('h2', {}, el('b', { className: 'alone', textContent: 'Knot map' }), pick, size, warn), canvas);
    document.querySelector('.viewbar').before(section);
    return { ...makePane(canvas), q, section, size, warn, pick, map: null, bitmap: null, stale: true };
  });
  const panes = [sourcePane, ...knotPanes];
  const chosen = () => knotPanes.find(p => p.q === quality);
  const comparing = () => $('compare').checked;
  const shown = () => comparing() ? panes : [sourcePane, chosen()];
  const mapOf = pane => pane.map || map;
  let lastUsed = sourcePane;

  // ---------- opening a drawing ----------

  let loadId = 0;
  const loadSvg = (name, text) => load(name, () => {
    const art = readSvg(text);
    return { blob: new Blob([art.markup], { type: 'image/svg+xml' }), finish: () => art };
  });
  const loadPixels = file => load(file.name, () => ({ blob: file, finish: bitmap => readPixels(bitmap) }));

  function readPixels(bitmap) {
    const { width: w, height: h } = bitmap;
    const pixels = KnotImage.analyse(bitmap.getContext('2d').getImageData(0, 0, w, h).data, w, h);
    const notes = [pixels.flat ? 'Soft edges in the image were cleaned up before knotting.'
      : 'This looks like a photo, so each knot takes the average colour of its area. Flat artwork or an SVG gives cleaner outlines.'];
    return { pixels, notes, page: { x: 0, y: 0, w, h } };
  }

  /** open() returns the file to display and how to read it once it has been drawn. */
  async function load(name, open) {
    const id = ++loadId;
    let url;
    try {
      const { blob, finish } = open();
      const image = new Image();
      image.src = url = URL.createObjectURL(blob);
      try { await image.decode(); } catch {
        throw new Error(`${name} could not be opened. Save it as SVG, PNG or JPG and upload that.`);
      }
      if (id !== loadId) return URL.revokeObjectURL(url); // a newer file was opened meanwhile
      const bitmap = document.createElement('canvas');
      const shrink = Math.min(1, 2400 / Math.max(image.width, image.height)); // keeps huge photos quick
      bitmap.width = Math.max(1, Math.round(image.width * shrink));
      bitmap.height = Math.max(1, Math.round(image.height * shrink));
      const ctx = bitmap.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(image, 0, 0, bitmap.width, bitmap.height);
      const art = finish(bitmap);
      if (drawing) URL.revokeObjectURL(drawing.image.src);
      drawing = { name, image, bitmap, ...art };
      widths = {};
      styles = newStyles();
      tips = drawing.shapes ? visibleTips(drawing.shapes) : [];
      looks = drawing.shapes ? KnotStyles.listLooks(drawing.shapes) : [];
      $('name').textContent = $('name').title = name;
      $('error').hidden = true;
      $('colours').value = drawing.pixels ? drawing.pixels.autoColours : 16;
      setSize(drawing.pixels ? 15 : KnotEngine.suggestCols(drawing.shapes, area()) / quality);
      for (const p of knotPanes) p.map = p.bitmap = null;
      rebuild();
      fit();
    } catch (e) {
      if (url) URL.revokeObjectURL(url);
      if (id === loadId) showError(e.message);
    }
  }

  let looks = []; // kinds of shape in the drawing

  /** Tips that can be seen, with those of stacked copies of one shape taken together. */
  function visibleTips(shapes) {
    const { w, h } = KnotEngine.artworkBounds(shapes) || drawing.page, near = Math.max(w, h) / 80, out = [];
    const test = document.createElement('canvas').getContext('2d');
    const outlines = shapes.map(s => {
      const path = new Path2D();
      for (const { pts } of s.subpaths) {
        path.moveTo(pts[0], pts[1]);
        for (let i = 2; i < pts.length; i += 2) path.lineTo(pts[i], pts[i + 1]);
        path.closePath();
      }
      return path;
    });
    for (const t of KnotStyles.findTips(shapes)) {
      if (shapes.some((s, k) => k > t.shape && s.fill && test.isPointInPath(outlines[k], t.x, t.y, s.evenOdd ? 'evenodd' : 'nonzero'))) continue;
      const same = out.find(o => Math.hypot(o.x - t.x, o.y - t.y) < near);
      if (same) same.ids.push(t.id); else out.push({ ids: [t.id], x: t.x, y: t.y });
    }
    return out;
  }

  const CORNERS = { drawn: ['As drawn', '#ffffff'], pointed: ['Pointed', '#ffc400'], smooth: ['Smooth', '#46c8ff'], wide: ['Wide', '#78e678'] };
  const cornerOf = id => styles.tips[id] || styles.looks[KnotStyles.lookKey(drawing.shapes[+id.split('/')[0]])]?.corners || 'drawn';

  function area() {
    const { shapes, pixels, page } = drawing;
    return $('trim').checked && (pixels ? pixels.bounds : KnotEngine.artworkBounds(shapes)) || page;
  }

  function openFile(file) {
    if (!file) return;
    if (/\.svg$/i.test(file.name) || file.type === 'image/svg+xml') file.text().then(text => loadSvg(file.name, text));
    else loadPixels(file);
  }

  let errorTimer;
  function showError(message) {
    $('error').textContent = message;
    $('error').hidden = false;
    clearTimeout(errorTimer);
    errorTimer = setTimeout(() => { $('error').hidden = true; }, 8000);
  }

  // ---------- building the knot map ----------

  const clean = input => {
    const n = Math.round(+input.value);
    return Number.isFinite(n) && input.value !== '' ? clamp(n, +input.min, +input.max) : +input.defaultValue || 100;
  };

  const UNITS = { in: [1, 1], ft: [1 / 12, 2], cm: [2.54, 1] }; // per inch, decimals shown
  const MAX_INCHES = 240, MIN_INCHES = 1;

  /** Set the finished width in inches. Height follows the drawing, and neither side may pass 20 ft. */
  function setSize(wide) {
    const { w, h } = area();
    if (!(wide > 0)) return;
    const next = Math.min(Math.max(wide, MIN_INCHES), MAX_INCHES, MAX_INCHES * w / h);
    if (Math.abs(next - inches) < 1e-6) return;
    inches = next;
    widths = {}; // widths picked for one size are out of scale at another
  }

  function showSize() {
    const [per, places] = UNITS[$('unit').value], { w, h } = area();
    $('width').value = +(inches * per).toFixed(places);
    $('height').value = +(inches * h / w * per).toFixed(places);
  }

  /** Everything changed: rebuild the chosen quality now and the others after it. */
  function rebuild() {
    for (const p of knotPanes) p.stale = true;
    refresh();
  }

  let queue;
  function refresh() {
    if (!drawing) return;
    const pane = chosen();
    if (pane.stale) build(pane);
    map = pane.map;
    for (const p of knotPanes) {
      if (!comparing() && p !== pane) { p.map = p.bitmap = null; p.stale = true; } // large maps are heavy to keep
      p.section.hidden = !shown().includes(p);
      p.section.classList.toggle('chosen', p === pane);
      p.pick.setAttribute('aria-pressed', p === pane);
      if (p.stale) { p.size.textContent = 'Working…'; p.warn.textContent = ''; }
    }
    showSize();
    showPanels();
    draw();
    clearTimeout(queue);
    const next = () => {
      const p = comparing() && knotPanes.find(k => k.stale);
      if (!p) return;
      build(p);
      draw();
      queue = setTimeout(next, 10); // a pause between maps keeps the page responsive
    };
    queue = setTimeout(next, 10);
  }

  function build(pane) {
    const { shapes, pixels } = drawing;
    const options = { area: area(), cols: Math.max(4, Math.round(inches * pane.q)), knotHeight: clean($('knotHeight')) / 100, widths: widths[pane.q], styles };
    const m = pane.map = pixels ? KnotImage.makeImageMap(pixels, options) : KnotEngine.makeKnotMap(shapes, options);
    pane.stale = false;
    pane.size.textContent = `${m.cols} × ${m.rows} knots`;
    pane.size.title = `${Math.round(pane.q * pane.q * m.cellW / m.cellH)} knots per square inch`;
    if (!comparing()) pane.size.textContent += `, ${pane.size.title.replace('knots ', '')}`;
    const worst = m.outlines.reduce((w, o) => Math.abs(o.off) > Math.abs(w.off) ? o : w, { off: 0 });
    pane.warn.textContent = !worst.off ? '' : worst.off < 0 ? 'Too thin' : 'Too thick';
    pane.warn.title = worst.off ? `The ${worst.width} unit outline is ${offText(worst.off)}. Knots are whole, so try another size or quality, or set the width by hand.` : '';
    paintBitmap(pane);
  }

  function choose(q) {
    if (q === quality) return;
    const before = chosen();
    quality = q;
    document.querySelector(`#quality input[value="${q}"]`).checked = true;
    if (!comparing()) chosen().view = { ...before.view };
    if (lastUsed === before) lastUsed = chosen();
    refresh();
  }

  const yarnColor = (i, m = map) => i ? m.palette[i - 1] : ground;

  function paintBitmap(pane) {
    const { map } = pane, rgb = map.counts.map((_, i) => parseInt(yarnColor(i, map).slice(1), 16));
    const mapBitmap = pane.bitmap = document.createElement('canvas');
    mapBitmap.width = map.cols;
    mapBitmap.height = map.rows;
    const ctx = mapBitmap.getContext('2d'), img = ctx.createImageData(map.cols, map.rows);
    map.cells.forEach((v, i) => {
      img.data[4 * i] = rgb[v] >> 16;
      img.data[4 * i + 1] = rgb[v] >> 8 & 255;
      img.data[4 * i + 2] = rgb[v] & 255;
      img.data[4 * i + 3] = 255;
    });
    ctx.putImageData(img, 0, 0);
  }

  function el(tag, props, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  }
  const swatch = color => {
    const s = el('span', { className: 'swatch' });
    s.style.background = color;
    return s;
  };

  const offText = off => off >= 1 ? `${(off + 1).toFixed(1)} times as thick as drawn`
    : `${Math.round(Math.abs(off) * 100)}% ${off < 0 ? 'thinner' : 'thicker'} than drawn`;

  /** A labelled list of choices: { value: text }. The first is the default. */
  function choice(label, about, options, value, change) {
    const select = el('select', {}, ...Object.entries(options).map(([v, text]) => el('option', { value: v, textContent: text, selected: v === value })));
    select.setAttribute('aria-label', `${label}, ${about}`);
    select.onchange = () => {
      const at = [...document.querySelectorAll('aside select')].indexOf(select);
      change(select.value);
      rebuild();
      document.querySelectorAll('aside select')[at]?.focus(); // the panel was redrawn
    };
    return el('label', {}, label, select);
  }

  function showShapes() {
    $('shapesSection').hidden = !drawing.shapes;
    $('cornersField').hidden = !tips.length;
    $('shapes').replaceChildren(...looks.map(l => {
      const sample = swatch(l.fill || 'transparent'), about = `${l.fill || 'no fill'}${l.stroke ? ` with outline ${l.stroke}` : ''}`;
      if (l.stroke) sample.style.border = `4px solid ${l.stroke}`;
      const now = styles.looks[l.key] || {}, set = (name, value) => { (styles.looks[l.key] ||= {})[name] = value; };
      const own = tips.flatMap(t => t.ids).filter(id => styles.tips[id] && KnotStyles.lookKey(drawing.shapes[+id.split('/')[0]]) === l.key).length;
      return el('li', {}, sample, el('span', { className: 'text' }, `${l.shapes} ${l.shapes === 1 ? 'shape' : 'shapes'}`,
        ...(own ? [el('small', {}, `${own} ${own === 1 ? 'tip' : 'tips'} set by hand`)] : [])),
      el('span', { className: 'options' },
        choice('Variant', about, { '': 'Standard', slim: 'Slim', full: 'Full', even: 'Even count' }, now.size || '', v => set('size', v)),
        ...(l.tips ? [choice('Corners', about, Object.fromEntries(Object.entries(CORNERS).map(([k, [text]]) => [k, text])), now.corners || 'drawn', v => {
          set('corners', v);
          for (const id of Object.keys(styles.tips)) if (KnotStyles.lookKey(drawing.shapes[+id.split('/')[0]]) === l.key) delete styles.tips[id];
        })] : [])));
    }));
  }

  function showPanels() {
    showShapes();
    const { pixels } = drawing;
    $('auto').hidden = $('outlineHint').hidden = !!pixels;
    $('colourField').hidden = !pixels;
    $('outlines').replaceChildren(...map.outlines.map((o, row) => {
      const step = (by, label, sign) => {
        const b = el('button', { type: 'button', textContent: sign, disabled: o.knots + by < 1 || o.knots + by > Math.max(20, 2 * o.auto) });
        b.setAttribute('aria-label', `${label} outline ${o.color}`);
        b.onclick = () => {
          (widths[quality] ||= {})[o.key] = o.knots + by;
          chosen().stale = true; // hand-set widths only affect this quality
          refresh();
          const again = $('outlines').children[row].querySelectorAll('button')[by < 0 ? 0 : 1];
          if (!again.disabled) again.focus();
        };
        return b;
      };
      return el('li', {}, swatch(o.color),
        el('span', { className: 'text' }, `${o.width} units wide`,
          el('small', {}, `${o.trueKnots.toFixed(1)} knots to scale, ${o.shapes} ${o.shapes === 1 ? 'shape' : 'shapes'}`),
          ...(o.off ? [el('small', { className: 'warn' }, offText(o.off))] : [])),
        el('span', { className: 'stepper' }, step(-1, 'Thinner', '−'), el('output', { textContent: o.knots }), step(1, 'Thicker', '+')),
        ...(pixels ? [] : [el('span', { className: 'options' },
          choice('Priority', `outline ${o.color}`, { 1: 'P1, kept', 2: 'P2, yields' }, String(o.priority), v => { (styles.outlines[o.key] ||= {}).priority = +v; }),
          ...(o.knots === 1 && o.priority === 1 ? [choice('45° lines', `outline ${o.color}`, { '': 'Diagonal', stairs: 'Staircase' }, o.steps || '', v => { (styles.outlines[o.key] ||= {}).steps = v; })] : []))]));
    }));
    if (!map.outlines.length) $('outlines').append(el('li', { textContent: pixels ? 'Outline widths can only be set for SVG files. In this image they follow the pixels.' : 'This drawing has no outlines.' }));

    const total = map.cells.length;
    const row = (i, sw, name) => el('li', {}, sw, el('span', { className: 'text' }, name,
      el('small', {}, `${map.counts[i].toLocaleString()} knots, ${(100 * map.counts[i] / total).toFixed(1)}%`)));
    const picker = el('input', { type: 'color', className: 'swatch', value: ground, title: 'Change ground colour' });
    picker.setAttribute('aria-label', 'Ground colour');
    picker.oninput = () => { ground = picker.value; knotPanes.filter(p => p.map).forEach(paintBitmap); draw(); };
    $('yarns').replaceChildren(
      ...map.palette.map((c, k) => [c, k + 1]).filter(([, i]) => map.counts[i]).sort((a, b) => map.counts[b[1]] - map.counts[a[1]])
        .map(([c, i]) => row(i, swatch(c), c)),
      row(0, picker, 'Ground (click to change)'));

    const notes = [...drawing.notes];
    if (pixels && Math.min(map.cellW, map.cellH) < 1.5) {
      notes.unshift('This image has too few pixels for this many knots, so it will look blocky. Use a larger image or a smaller size.');
    }
    if (map.linesChecked === false) {
      notes.unshift('This piece is so large that thin lines were not checked for breaks. Look them over, or use a smaller size.');
    }
    if (map.lostFills) {
      notes.unshift(`${map.lostFills} ${map.lostFills === 1 ? 'shape is' : 'shapes are'} too small to show any fill. Use a larger size, more knots per inch or a thinner outline.`);
    }
    $('notes').replaceChildren(...notes.map(textContent => el('li', { textContent })));
  }

  // ---------- drawing the panes ----------

  let frame = 0, moving = false, settle;
  function draw(inMotion) {
    if (inMotion) {
      moving = true;
      clearTimeout(settle);
      settle = setTimeout(() => { moving = false; draw(); }, 140);
    }
    frame ||= requestAnimationFrame(() => { frame = 0; shown().forEach(paintPane); });
  }

  function paintPane(pane) {
    const { canvas, ctx, view } = pane;
    const dpr = window.devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#c3c6c8';
    ctx.fillRect(0, 0, w, h);
    const map = pane === sourcePane ? mapOf(pane) : pane.map;
    if (!map) return;
    const X = x => (x - view.x) * view.scale + w / 2, Y = y => (y - view.y) * view.scale + h / 2;
    const cw = map.cellW * view.scale, ch = map.cellH * view.scale;
    const left = X(map.x), top = Y(map.y), width = cw * map.cols, height = ch * map.rows;

    ctx.fillStyle = ground;
    ctx.fillRect(left, top, width, height);
    if (pane !== sourcePane) {
      ctx.imageSmoothingEnabled = cw < 1;
      ctx.drawImage(pane.bitmap, left, top, width, height);
    } else {
      const { page, image, bitmap } = drawing;
      // The vector is redrawn sharp once the view rests; the bitmap keeps movement smooth.
      const sharp = !moving && page.w * view.scale * dpr > bitmap.width;
      ctx.save();
      ctx.beginPath();
      ctx.rect(left, top, width, height);
      ctx.clip();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(sharp ? image : bitmap, X(page.x), Y(page.y), page.w * view.scale, page.h * view.scale);
      ctx.restore();
    }

    if ($('grid').checked) {
      const lines = (every, alpha) => {
        ctx.beginPath();
        const c0 = Math.max(0, Math.floor(-left / cw)), c1 = Math.min(map.cols, Math.ceil((w - left) / cw));
        const r0 = Math.max(0, Math.floor(-top / ch)), r1 = Math.min(map.rows, Math.ceil((h - top) / ch));
        const x0 = Math.max(0, left), x1 = Math.min(w, left + width), y0 = Math.max(0, top), y1 = Math.min(h, top + height);
        for (let c = Math.ceil(c0 / every) * every; c <= c1; c += every) { const x = Math.round(left + c * cw) + 0.5; ctx.moveTo(x, y0); ctx.lineTo(x, y1); }
        for (let r = Math.ceil(r0 / every) * every; r <= r1; r += every) { const y = Math.round(top + r * ch) + 0.5; ctx.moveTo(x0, y); ctx.lineTo(x1, y); }
        ctx.strokeStyle = `rgba(70,78,84,${alpha})`;
        ctx.lineWidth = 1;
        ctx.stroke();
      };
      const small = Math.min(cw, ch);
      if (small >= 4) lines(1, clamp((small - 2) / 24, 0.1, 0.35));
      if (small >= 1.5) lines(10, small >= 4 ? 0.6 : 0.25);
    }

    if (pane === sourcePane && editing()) {
      for (const t of tips) {
        ctx.beginPath();
        ctx.arc(X(t.x), Y(t.y), w < 400 ? 4 : 6, 0, 2 * Math.PI);
        ctx.fillStyle = CORNERS[cornerOf(t.ids[0])][1];
        ctx.fill();
        ctx.strokeStyle = '#23282b';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }

    // The knot under the cursor, marked at the same spot in every pane.
    const k = hoverCell(map);
    if (k) {
      const x = left + k.c * cw, y = top + k.r * ch;
      for (const [color, grow] of [['#fff', 2.5], ['#2c3f86', 1]]) {
        ctx.strokeStyle = color;
        ctx.lineWidth = grow === 1 ? 2 : 1.5;
        ctx.strokeRect(x - grow, y - grow, cw + 2 * grow, ch + 2 * grow);
      }
    }
  }

  const editing = () => $('corners').checked && tips.length > 0;

  /** The corner marker at a point of the drawing pane, in pane pixels. */
  function tipAt({ x, y }) {
    if (!editing()) return null;
    const { canvas, view } = sourcePane;
    const off = t => Math.hypot((t.x - view.x) * view.scale + canvas.clientWidth / 2 - x, (t.y - view.y) * view.scale + canvas.clientHeight / 2 - y);
    const near = tips.reduce((a, b) => off(b) < off(a) ? b : a);
    return off(near) <= 14 ? near : null;
  }

  /** Give one tip the next corner style. */
  function nextCorner(tip) {
    const names = Object.keys(CORNERS), style = names[(names.indexOf(cornerOf(tip.ids[0])) + 1) % names.length];
    for (const id of tip.ids) styles.tips[id] = style;
    rebuild();
  }

  function hoverCell(map) {
    if (!hover || !map) return null;
    const c = Math.floor((hover.x - map.x) / map.cellW), r = Math.floor((hover.y - map.y) / map.cellH);
    return c >= 0 && r >= 0 && c < map.cols && r < map.rows ? { c, r } : null;
  }

  function showReadout() {
    const map = hover && mapOf(hover.pane), k = hoverCell(map);
    if (!k) return $('readout').replaceChildren();
    const v = map.cells[k.r * map.cols + k.c];
    $('readout').replaceChildren(swatch(yarnColor(v, map)), `Knot ${k.c + 1}, row ${k.r + 1}`);
  }

  // ---------- moving and zooming ----------

  function setView(pane, view) {
    const base = fitted(pane).scale;
    view.scale = clamp(view.scale, base / 4, Math.max(base, 80 / map.cellW));
    lastUsed = pane;
    for (const p of $('sync').checked ? shown() : [pane]) p.view = { ...view };
    draw(true);
  }

  function fitted({ canvas }) {
    const w = map.cellW * map.cols, h = map.cellH * map.rows;
    const scale = 0.94 * Math.min(canvas.clientWidth / w, canvas.clientHeight / h);
    return { x: map.x + w / 2, y: map.y + h / 2, scale: scale > 0 ? scale : 1 };
  }

  function fit() {
    if (!map) return;
    for (const p of shown()) p.view = fitted(p);
    draw();
  }

  /** Zoom while keeping the artwork point at (px, py), in pane pixels, where it is. */
  function zoomAt(pane, factor, px = pane.canvas.clientWidth / 2, py = pane.canvas.clientHeight / 2) {
    const v = pane.view, dx = px - pane.canvas.clientWidth / 2, dy = py - pane.canvas.clientHeight / 2;
    const base = fitted(pane).scale;
    const scale = clamp(v.scale * factor, base / 4, Math.max(base, 80 / map.cellW));
    setView(pane, { x: v.x + dx / v.scale - dx / scale, y: v.y + dy / v.scale - dy / scale, scale });
  }

  function pan(pane, dx, dy) {
    const v = pane.view;
    setView(pane, { x: v.x - dx / v.scale, y: v.y - dy / v.scale, scale: v.scale });
  }

  for (const pane of panes) {
    const { canvas } = pane;
    const fingers = new Map();
    let pressed = null; // corner marker pressed, until the pointer moves away
    const pos = e => { const b = canvas.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };

    canvas.addEventListener('wheel', e => {
      e.preventDefault();
      if (!map) return;
      const p = pos(e), unit = e.deltaMode === 1 ? 30 : 1;
      zoomAt(pane, Math.exp(-clamp(e.deltaY * unit, -240, 240) * 0.002), p.x, p.y);
    }, { passive: false });

    canvas.addEventListener('pointerdown', e => {
      if (!map || e.button > 1) return;
      canvas.setPointerCapture(e.pointerId);
      fingers.set(e.pointerId, pos(e));
      const tip = pane === sourcePane && fingers.size === 1 && tipAt(pos(e));
      pressed = tip ? { tip, ...pos(e) } : null;
      canvas.classList.add('dragging');
    });
    canvas.addEventListener('pointermove', e => {
      if (!map) return;
      const p = pos(e), from = fingers.get(e.pointerId);
      if (pressed && Math.hypot(p.x - pressed.x, p.y - pressed.y) < 5) return; // a click, not a drag
      pressed = null;
      if (pane === sourcePane) canvas.style.cursor = !from && tipAt(p) ? 'pointer' : '';
      if (from) {
        const other = [...fingers].find(([id]) => id !== e.pointerId)?.[1];
        if (other) { // pinch: each finger accounts for its own half of the movement
          const span = q => Math.max(10, Math.hypot(q.x - other.x, q.y - other.y));
          zoomAt(pane, span(p) / span(from), (p.x + other.x) / 2, (p.y + other.y) / 2);
          pan(pane, (p.x - from.x) / 2, (p.y - from.y) / 2);
        } else pan(pane, p.x - from.x, p.y - from.y);
        fingers.set(e.pointerId, p);
      }
      const v = pane.view;
      hover = { pane, x: v.x + (p.x - canvas.clientWidth / 2) / v.scale, y: v.y + (p.y - canvas.clientHeight / 2) / v.scale };
      showReadout();
      draw();
    });
    const release = e => { fingers.delete(e.pointerId); if (!fingers.size) canvas.classList.remove('dragging'); };
    canvas.addEventListener('pointerup', e => { const click = pressed; pressed = null; release(e); if (click) nextCorner(click.tip); });
    canvas.addEventListener('pointercancel', e => { pressed = null; release(e); });
    canvas.addEventListener('pointerleave', () => { hover = null; showReadout(); draw(); });

    canvas.addEventListener('keydown', e => {
      if (!map || e.ctrlKey || e.metaKey || e.altKey) return;
      const keys = {
        ArrowLeft: () => pan(pane, 60, 0), ArrowRight: () => pan(pane, -60, 0),
        ArrowUp: () => pan(pane, 0, 60), ArrowDown: () => pan(pane, 0, -60),
        '+': () => zoomAt(pane, 1.3), '=': () => zoomAt(pane, 1.3), '-': () => zoomAt(pane, 1 / 1.3), 0: fit,
      };
      if (keys[e.key]) { e.preventDefault(); keys[e.key](); }
    });
  }

  // ---------- saving ----------

  function save(canvas, suffix) {
    canvas.toBlob(blob => {
      if (!blob) return showError('This chart is too large to save. Use a smaller size or fewer knots per inch.');
      const a = el('a', { href: URL.createObjectURL(blob), download: `${drawing.name.replace(/\.\w+$/, '')} ${quality}x${quality} ${suffix}.png` });
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    });
  }

  function chartCanvas() {
    const ratio = map.cellH / map.cellW, margin = 44;
    // Browsers refuse canvases beyond roughly 16k pixels a side.
    const cw = clamp(Math.floor(Math.min(12000 / map.cols, 12000 / map.rows / ratio)), 2, 16);
    const ch = Math.max(2, Math.round(cw * ratio)), W = cw * map.cols, H = ch * map.rows;
    const canvas = el('canvas', { width: W + margin * 2, height: H + margin * 2 }), ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.translate(margin, margin);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(chosen().bitmap, 0, 0, W, H);
    for (const [every, style] of [[1, 'rgba(70,78,84,.35)'], [10, 'rgba(30,34,38,.85)']]) {
      if (every === 1 && Math.min(cw, ch) < 4) continue;
      ctx.fillStyle = style;
      for (let c = 0; c <= map.cols; c += every) ctx.fillRect(c * cw, 0, 1, H);
      for (let r = 0; r <= map.rows; r += every) ctx.fillRect(0, r * ch, W, 1);
    }
    ctx.fillStyle = '#23282b';
    ctx.font = '13px Bahnschrift, "Segoe UI", sans-serif';
    const gap = size => Math.max(10, Math.ceil(36 / size / 10) * 10);
    ctx.textAlign = 'center';
    for (let c = gap(cw); c <= map.cols; c += gap(cw)) { ctx.fillText(c, c * cw, -10); ctx.fillText(c, c * cw, H + 21); }
    ctx.textBaseline = 'middle';
    for (let r = gap(ch); r <= map.rows; r += gap(ch)) {
      ctx.textAlign = 'right'; ctx.fillText(r, -8, r * ch);
      ctx.textAlign = 'left'; ctx.fillText(r, W + 8, r * ch);
    }
    return canvas;
  }

  // ---------- controls ----------

  $('file').onchange = e => { openFile(e.target.files[0]); e.target.value = ''; };
  $('knotHeight').onchange = e => { e.target.value = clean(e.target); rebuild(); };
  $('width').onchange = () => { if (drawing) { setSize($('width').value / UNITS[$('unit').value][0]); rebuild(); } };
  $('height').onchange = () => {
    if (!drawing) return;
    setSize($('height').value / UNITS[$('unit').value][0] * area().w / area().h);
    rebuild();
  };
  $('unit').onchange = () => drawing && showSize();
  for (const { q } of knotPanes) {
    const radio = el('input', { type: 'radio', name: 'quality', value: q, checked: q === quality });
    radio.onchange = () => choose(q);
    $('quality').append(el('label', { title: `${q} × ${q}, ${q * q} knots per square inch` }, radio, el('span', {}, q)));
  }
  $('colours').onchange = e => {
    if (!drawing?.pixels) return;
    e.target.value = clean(e.target);
    KnotImage.setColours(drawing.pixels, +e.target.value);
    rebuild();
  };
  $('auto').onclick = () => {
    if (!drawing?.shapes) return;
    delete widths[quality];
    setSize(KnotEngine.suggestCols(drawing.shapes, area()) / quality);
    rebuild();
  };
  $('trim').onchange = () => {
    if (!drawing) return;
    // Keep the knots the same size; only the edge of the map moves.
    const kept = widths;
    setSize(area().w / map.cellW / quality);
    widths = kept; // same scale, so hand-set outlines still fit
    rebuild();
    fit();
  };
  $('compare').onchange = () => {
    if (!map) return;
    // Panes change size, so keep the same spot at the same zoom relative to the pane.
    const from = shown().includes(lastUsed) && lastUsed.canvas.clientWidth ? lastUsed : sourcePane;
    const { x, y, scale } = from.view, zoom = scale / fitted(from).scale;
    document.querySelector('.views').classList.toggle('compare', comparing());
    chosen().stale = true; // its heading differs between the two layouts
    refresh();
    for (const p of shown()) p.view = { x, y, scale: zoom * fitted(p).scale };
    lastUsed = sourcePane;
    draw();
  };
  $('grid').onchange = () => draw();
  $('corners').onchange = () => draw();
  $('sync').onchange = () => { if (map && $('sync').checked) setView(lastUsed, lastUsed.view); };
  const zoomButton = factor => () => {
    if (!map) return;
    if ($('sync').checked) return zoomAt(lastUsed, factor);
    const keep = lastUsed;
    shown().forEach(p => zoomAt(p, factor));
    lastUsed = keep;
  };
  $('zoomIn').onclick = zoomButton(1.4);
  $('zoomOut').onclick = zoomButton(1 / 1.4);
  $('fit').onclick = fit;
  $('savePixels').onclick = () => map && save(chosen().bitmap, 'knots');
  $('saveChart').onclick = () => map && save(chartCanvas(), 'chart');

  let drags = 0;
  addEventListener('dragenter', () => { drags++; document.body.classList.add('dropping'); });
  addEventListener('dragleave', () => { if (--drags <= 0) { drags = 0; document.body.classList.remove('dropping'); } });
  addEventListener('dragover', e => e.preventDefault());
  addEventListener('drop', e => {
    e.preventDefault();
    drags = 0;
    document.body.classList.remove('dropping');
    openFile(e.dataTransfer.files[0]);
  });
  new ResizeObserver(() => draw()).observe($('source'));

  loadSvg(SAMPLE.name, SAMPLE.text);
})();
