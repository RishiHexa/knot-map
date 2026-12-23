/* Reads an SVG file into the plain shapes the knot engine works on.
 * The browser resolves CSS, inherited styles and nested transforms for us. */
(function () {
  'use strict';
  const GEOMETRY = 'path,rect,circle,ellipse,line,polyline,polygon';
  const NOT_PAINTED = 'defs,clipPath,mask,pattern,marker,symbol';
  const swatch = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const num = (el, name) => { try { return el[name].baseVal.value; } catch { return 0; } };

  /** Any CSS colour -> '#rrggbb', or null when it is invisible. */
  function toHex(css) {
    swatch.clearRect(0, 0, 1, 1);
    swatch.fillStyle = '#000';
    swatch.fillStyle = css;
    swatch.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = swatch.getImageData(0, 0, 1, 1).data;
    return a < 13 ? null : '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
  }

  function paint(value, svg, notes) {
    if (!value || value === 'none') return null;
    const ref = /^url\(["']?[^"')]*#([^"')]+)["']?\)/.exec(value);
    if (!ref) return toHex(value);
    let el = svg.getElementById(ref[1]);
    for (let hop = 0; el && hop < 5 && !el.querySelector('stop'); hop++) {
      const href = el.getAttribute('href') || el.getAttribute('xlink:href');
      el = href && href[0] === '#' ? svg.getElementById(href.slice(1)) : null;
    }
    const stops = el ? [...el.querySelectorAll('stop')].map(s => toHex(getComputedStyle(s).stopColor)).filter(Boolean) : [];
    if (!stops.length) { notes.add('Pattern fills are shown as plain grey.'); return '#888888'; }
    notes.add('Gradients are flattened to their average colour.');
    const avg = k => Math.round(stops.reduce((t, s) => t + parseInt(s.slice(k, k + 2), 16), 0) / stops.length);
    return '#' + [1, 3, 5].map(k => avg(k).toString(16).padStart(2, '0')).join('');
  }

  function pathData(el) {
    const n = name => num(el, name);
    const oval = (cx, cy, rx, ry) => rx > 0 && ry > 0
      ? `M${cx - rx} ${cy}A${rx} ${ry} 0 1 1 ${cx + rx} ${cy}A${rx} ${ry} 0 1 1 ${cx - rx} ${cy}Z` : '';
    switch (el.localName) {
      case 'path': return el.getAttribute('d') || '';
      case 'circle': return oval(n('cx'), n('cy'), n('r'), n('r'));
      case 'ellipse': return oval(n('cx'), n('cy'), n('rx'), n('ry'));
      case 'line': return `M${n('x1')} ${n('y1')}L${n('x2')} ${n('y2')}`;
      case 'polyline': return 'M' + (el.getAttribute('points') || '');
      case 'polygon': return 'M' + (el.getAttribute('points') || '') + 'Z';
      case 'rect': {
        const x = n('x'), y = n('y'), w = n('width'), h = n('height');
        if (!(w > 0 && h > 0)) return '';
        let rx = n('rx'), ry = n('ry');
        if (!el.hasAttribute('rx')) rx = ry;
        if (!el.hasAttribute('ry')) ry = rx;
        rx = Math.min(rx, w / 2); ry = Math.min(ry, h / 2);
        if (!rx || !ry) return `M${x} ${y}h${w}v${h}h${-w}Z`;
        const a = (dx, dy) => `a${rx} ${ry} 0 0 1 ${dx} ${dy}`;
        return `M${x + rx} ${y}h${w - 2 * rx}${a(rx, ry)}v${h - 2 * ry}${a(-rx, ry)}h${2 * rx - w}${a(-rx, -ry)}v${2 * ry - h}${a(rx, -ry)}Z`;
      }
    }
    return '';
  }

  /** Replace <use> with real copies so every instance has its own position. */
  function expandUses(svg) {
    for (let budget = 5000; budget > 0; budget--) {
      const use = [...svg.querySelectorAll('use')].find(u => !u.closest(NOT_PAINTED));
      if (!use) return;
      const id = (use.getAttribute('href') || use.getAttribute('xlink:href') || '').slice(1);
      const target = id && svg.getElementById(id);
      const g = document.createElementNS(svg.namespaceURI, 'g');
      for (const a of use.attributes) {
        if (!/^(x|y|width|height|href|xlink:href|id)$/.test(a.name)) g.setAttribute(a.name, a.value);
      }
      g.setAttribute('transform', `${use.getAttribute('transform') || ''} translate(${num(use, 'x')} ${num(use, 'y')})`);
      if (target && !target.contains(use)) {
        if (target.localName === 'symbol') for (const c of target.children) g.append(c.cloneNode(true));
        else { const copy = target.cloneNode(true); copy.removeAttribute('id'); g.append(copy); }
      }
      use.replaceWith(g);
    }
  }

  function readSvg(text) {
    const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
    const src = doc.documentElement;
    if (doc.querySelector('parsererror') || src.localName !== 'svg') {
      throw new Error('This file is not a readable SVG. Export it again as SVG and reopen it.');
    }
    // The drawing is only measured, never run.
    doc.querySelectorAll('script,foreignObject,animate,animateTransform,animateMotion,set').forEach(e => e.remove());
    doc.querySelectorAll('style').forEach(e => { e.textContent = e.textContent.replace(/@import[^;]*;?/g, ''); });
    for (const e of [src, ...src.querySelectorAll('*')]) {
      for (const a of [...e.attributes]) if (/^on/i.test(a.name)) e.removeAttribute(a.name);
    }

    const notes = new Set();
    if (src.querySelector('image')) notes.add('Embedded photos are left out. Only drawn shapes become knots.');
    if (src.querySelector('text')) notes.add('Text is left out. Convert it to outlines before exporting.');
    if (src.querySelector('[clip-path],[mask]')) notes.add('Clipping and masks are ignored, so hidden parts may show.');
    src.querySelectorAll('image').forEach(e => e.remove());

    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;overflow:hidden;opacity:0;pointer-events:none';
    document.body.append(host);
    try {
      const svg = document.importNode(src, true);
      host.attachShadow({ mode: 'open' }).append(svg); // keeps the file's <style> away from the app
      expandUses(svg);

      const vb = svg.viewBox.baseVal;
      let page = vb && vb.width > 0 && vb.height > 0 ? { x: vb.x, y: vb.y, w: vb.width, h: vb.height } : null;
      if (!page) {
        const px = name => /%/.test(src.getAttribute(name) || '%') ? 0 : num(svg, name);
        const w = px('width'), h = px('height');
        const b = svg.getBBox();
        page = w > 0 && h > 0 ? { x: 0, y: 0, w, h } : { x: b.x, y: b.y, w: b.width, h: b.height };
      }
      if (!(page.w > 0 && page.h > 0)) throw new Error('This SVG is empty. Open one that contains drawn shapes.');
      svg.setAttribute('viewBox', `${page.x} ${page.y} ${page.w} ${page.h}`);
      svg.setAttribute('width', page.w);
      svg.setAttribute('height', page.h);
      src.setAttribute('viewBox', svg.getAttribute('viewBox'));

      const toPage = svg.getScreenCTM().inverse();
      const tol = Math.max(page.w, page.h) / 20000;
      const shapes = [];
      for (const el of svg.querySelectorAll(GEOMETRY)) {
        if (el.closest(NOT_PAINTED) || !el.getClientRects().length) continue;
        const css = getComputedStyle(el);
        if (css.visibility !== 'visible' || +css.opacity === 0) continue;
        const m = toPage.multiply(el.getScreenCTM());
        const scale = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c));
        const strokeWidth = parseFloat(css.strokeWidth) * scale;
        if ([css.opacity, css.fillOpacity, css.strokeOpacity].some(o => +o > 0 && +o < 1)) {
          notes.add('See-through colours are knotted as solid yarn.');
        }
        const fill = el.localName === 'line' || +css.fillOpacity === 0 ? null : paint(css.fill, svg, notes);
        const stroke = strokeWidth > 0 && +css.strokeOpacity > 0 ? paint(css.stroke, svg, notes) : null;
        const subpaths = KnotEngine.flattenPath(pathData(el), [m.a, m.b, m.c, m.d, m.e, m.f], tol);
        if (subpaths.length && (fill || stroke)) {
          shapes.push({ subpaths, fill, stroke, strokeWidth: stroke ? strokeWidth : 0, evenOdd: css.fillRule === 'evenodd', squareCorners: css.strokeLinejoin === 'miter' });
        }
      }
      if (!shapes.length) throw new Error('No drawn shapes found in this SVG. A photo saved as SVG needs to be traced first.');
      // A sized copy for display: without width and height some browsers will not draw it.
      const k = 2000 / Math.max(page.w, page.h);
      src.setAttribute('width', page.w * k);
      src.setAttribute('height', page.h * k);
      return { shapes: KnotEngine.resolveShapes(shapes), page, notes: [...notes], markup: new XMLSerializer().serializeToString(src) };
    } finally {
      host.remove();
    }
  }

  window.readSvg = readSvg;
})();
