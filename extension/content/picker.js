// PMT Inspector: color picker (EyeDropper) + element inspector + distance measuring.
// Injected on demand; running it again closes it (toggle).
(() => {
  if (window.__pmtInspector) {
    window.__pmtInspector.destroy();
    return;
  }

  // ------------------------------------------------------------ color helpers
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const hex2 = (n) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
  function parseColor(str) {
    const m = String(str).match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?\s*\)/i);
    if (m) {
      let a = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
      return { r: +m[1], g: +m[2], b: +m[3], a };
    }
    const h = String(str).match(/^#([0-9a-f]{6})([0-9a-f]{2})?$/i);
    if (h) {
      const n = parseInt(h[1], 16);
      return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: h[2] ? parseInt(h[2], 16) / 255 : 1 };
    }
    return null;
  }
  const toHex = (c) => `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}${c.a < 1 ? hex2(c.a * 255) : ''}`;
  function toHsl({ r, g, b }) {
    r /= 255;
    g /= 255;
    b /= 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    let h = 0;
    let s = 0;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
      h *= 60;
    }
    return `hsl(${Math.round(h)}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%)`;
  }
  const cssColor = (str) => {
    const c = parseColor(str);
    if (!c) return str || '—';
    if (c.a === 0) return 'transparent';
    return toHex(c);
  };

  // ------------------------------------------------------------ UI
  const host = document.createElement('pmt-inspector');
  host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483646;pointer-events:none;';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `
  <style>
    :host{all:initial}
    *{box-sizing:border-box}
    .layer{position:fixed;pointer-events:none}
    .m{background:rgba(246,178,107,.35)}
    .p{background:rgba(147,196,125,.40)}
    .c{background:rgba(111,168,220,.45)}
    .lock{outline:2px solid #e11d48;outline-offset:-1px}
    .tip{position:fixed;padding:4px 8px;border-radius:6px;background:#0f172a;color:#f8fafc;font:12px/1.5 ui-monospace,SFMono-Regular,Consolas,monospace;white-space:nowrap;pointer-events:none;box-shadow:0 4px 12px rgba(0,0,0,.3)}
    .tip b{color:#5eead4;font-weight:600}
    .line{position:fixed;background:#e11d48;pointer-events:none}
    .lbl{position:fixed;padding:1px 5px;border-radius:4px;background:#e11d48;color:#fff;font:11px/1.5 ui-monospace,Consolas,monospace;pointer-events:none;transform:translate(-50%,-50%)}
    .panel{position:fixed;right:16px;bottom:16px;width:330px;max-height:70vh;overflow:auto;pointer-events:auto;background:#fff;color:#0f172a;border:1px solid #e2e8f0;border-radius:12px;box-shadow:0 12px 32px rgba(15,23,42,.22);font:13px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}
    .panel.left{right:auto;left:16px}
    .hd{display:flex;align-items:center;gap:6px;padding:10px 12px;border-bottom:1px solid #e2e8f0}
    .hd strong{flex:1;font-size:13px;white-space:nowrap}
    button{font:inherit;cursor:pointer;border:1px solid #cbd5e1;background:#f8fafc;color:#0f172a;border-radius:7px;padding:5px 9px}
    button:hover{background:#eef2f7}
    button.pri{background:#0f766e;border-color:#0f766e;color:#fff}
    button.pri:hover{background:#115e59}
    button.x{border:0;background:transparent;font-size:16px;line-height:1;padding:4px 6px}
    .sec{padding:10px 12px;border-bottom:1px solid #f1f5f9}
    .sec:last-child{border-bottom:0}
    .k{color:#64748b;font-size:11px;text-transform:uppercase;letter-spacing:.04em;margin-bottom:6px}
    .row{display:flex;justify-content:space-between;gap:10px;padding:2px 0}
    .row span:first-child{color:#64748b}
    .row span:last-child{font-family:ui-monospace,Consolas,monospace;text-align:right;word-break:break-all}
    .copy{cursor:copy;border-radius:4px}
    .copy:hover{background:#ecfeff}
    .sw{display:inline-block;width:12px;height:12px;border-radius:3px;border:1px solid rgba(0,0,0,.15);vertical-align:-2px;margin-right:5px}
    .big{display:flex;gap:10px;align-items:center}
    .big .sw{width:40px;height:40px;border-radius:8px;margin:0}
    .hint{color:#64748b;font-size:12px}
    .toast{position:fixed;left:50%;top:16px;transform:translateX(-50%);padding:6px 12px;border-radius:8px;background:#0f766e;color:#fff;font:13px/1.4 system-ui,sans-serif;pointer-events:none}
    @media (prefers-color-scheme: dark){
      .panel{background:#0f172a;color:#e2e8f0;border-color:#1e293b}
      .hd,.sec{border-color:#1e293b}
      button{background:#1e293b;border-color:#334155;color:#e2e8f0}
      button:hover{background:#273449}
      .copy:hover{background:#134e4a}
    }
  </style>
  <div class="layer m"></div><div class="layer p"></div><div class="layer c"></div>
  <div class="layer lock" hidden></div>
  <div class="tip" hidden></div>
  <div class="measure"></div>
  <div class="panel">
    <div class="hd"><strong>PMT Inspector</strong>
      <button class="pri" data-act="pick" title="Lấy màu bất kỳ điểm nào trên màn hình">Lấy màu</button>
      <button data-act="pause" title="Tạm dừng / tiếp tục soi element">Tạm dừng</button>
      <button class="x" data-act="close" title="Đóng (Esc)">✕</button>
    </div>
    <div class="sec color" hidden></div>
    <div class="sec el"><div class="hint">Di chuột lên trang để xem kích thước, font, màu. Click để khoá element, rồi di sang element khác để đo khoảng cách. Esc để bỏ khoá hoặc thoát.</div></div>
  </div>`;

  const $ = (s) => root.querySelector(s);
  const layers = { m: $('.m'), p: $('.p'), c: $('.c') };
  const lockBox = $('.lock');
  const tip = $('.tip');
  const measureBox = $('.measure');
  const panel = $('.panel');
  const colorSec = $('.color');
  const elSec = $('.el');
  let hovered = null;
  let locked = null;
  let paused = false;

  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

  function toast(text) {
    const t = document.createElement('div');
    t.className = 'toast';
    t.textContent = text;
    root.appendChild(t);
    setTimeout(() => t.remove(), 1400);
  }

  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0';
      root.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    toast(`Đã copy: ${text.length > 40 ? `${text.slice(0, 40)}…` : text}`);
  }

  function place(el, r) {
    Object.assign(el.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${Math.max(0, r.width)}px`, height: `${Math.max(0, r.height)}px` });
  }

  function selectorOf(el) {
    let s = el.tagName.toLowerCase();
    if (el.id) s += `#${el.id}`;
    const cls = [...el.classList].slice(0, 2);
    if (cls.length) s += `.${cls.join('.')}`;
    return s;
  }

  const box4 = (cs, p) => {
    const v = ['top', 'right', 'bottom', 'left'].map((k) => cs.getPropertyValue(`${p}-${k}${p === 'border' ? '-width' : ''}`));
    if (v.every((x) => x === v[0])) return v[0];
    if (v[0] === v[2] && v[1] === v[3]) return `${v[0]} ${v[1]}`;
    return v.join(' ');
  };

  function info(el) {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return {
      sel: selectorOf(el),
      w: Math.round(r.width * 100) / 100,
      h: Math.round(r.height * 100) / 100,
      family: cs.fontFamily,
      size: cs.fontSize,
      weight: cs.fontWeight,
      lh: cs.lineHeight,
      color: cssColor(cs.color),
      bg: cssColor(cs.backgroundColor),
      margin: box4(cs, 'margin'),
      padding: box4(cs, 'padding'),
      border: box4(cs, 'border'),
      radius: cs.borderRadius,
    };
  }

  function drawBoxes(el) {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const n = (k) => parseFloat(cs.getPropertyValue(k)) || 0;
    const m = { t: n('margin-top'), r: n('margin-right'), b: n('margin-bottom'), l: n('margin-left') };
    const b = { t: n('border-top-width'), r: n('border-right-width'), b: n('border-bottom-width'), l: n('border-left-width') };
    const p = { t: n('padding-top'), r: n('padding-right'), b: n('padding-bottom'), l: n('padding-left') };
    place(layers.m, { left: r.left - m.l, top: r.top - m.t, width: r.width + m.l + m.r, height: r.height + m.t + m.b });
    place(layers.p, { left: r.left + b.l, top: r.top + b.t, width: r.width - b.l - b.r, height: r.height - b.t - b.b });
    place(layers.c, { left: r.left + b.l + p.l, top: r.top + b.t + p.t, width: r.width - b.l - b.r - p.l - p.r, height: r.height - b.t - b.b - p.t - p.b });
    for (const l of Object.values(layers)) l.hidden = false;
    return r;
  }

  function showTip(el, r) {
    const i = info(el);
    tip.innerHTML = `<b>${esc(i.sel)}</b> ${i.w} × ${i.h}<br>${esc(i.size)} / ${esc(i.lh)} · ${esc(i.weight)} · ${esc(i.color)}`;
    tip.hidden = false;
    const tr = tip.getBoundingClientRect();
    let top = r.top - tr.height - 6;
    if (top < 4) top = r.bottom + 6;
    if (top + tr.height > innerHeight - 4) top = Math.max(4, innerHeight - tr.height - 4);
    const left = clamp(r.left, 4, Math.max(4, innerWidth - tr.width - 4));
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  }

  function renderInfo(el) {
    const i = info(el);
    const row = (k, v, copyVal) => `<div class="row"><span>${k}</span><span class="${copyVal ? 'copy' : ''}" ${copyVal ? `data-copy="${esc(copyVal)}"` : ''}>${v}</span></div>`;
    const sw = (c) => (c.startsWith('#') ? `<i class="sw" style="background:${esc(c)}"></i>` : '');
    elSec.innerHTML = `
      <div class="k">${locked ? 'Element đã khoá' : 'Element'}</div>
      ${row('Selector', esc(i.sel), i.sel)}
      ${row('Kích thước', `${i.w} × ${i.h}`, `${i.w}px × ${i.h}px`)}
      ${row('Font', esc(i.family.split(',')[0].replace(/["']/g, '')), i.family)}
      ${row('Cỡ / dòng', `${esc(i.size)} / ${esc(i.lh)}`, `font-size: ${i.size}; line-height: ${i.lh};`)}
      ${row('Độ đậm', esc(i.weight), i.weight)}
      ${row('Màu chữ', sw(i.color) + esc(i.color), i.color)}
      ${row('Nền', sw(i.bg) + esc(i.bg), i.bg)}
      ${row('Margin', esc(i.margin), i.margin)}
      ${row('Padding', esc(i.padding), i.padding)}
      ${row('Border', esc(i.border), i.border)}
      ${row('Bo góc', esc(i.radius), i.radius)}
      ${locked ? '<div style="margin-top:8px"><button data-act="css">Copy CSS</button></div>' : ''}`;
  }

  function cssText(el) {
    const i = info(el);
    return [
      `/* ${i.sel} */`,
      `width: ${i.w}px;`,
      `height: ${i.h}px;`,
      `font-family: ${i.family};`,
      `font-size: ${i.size};`,
      `font-weight: ${i.weight};`,
      `line-height: ${i.lh};`,
      `color: ${i.color};`,
      i.bg !== 'transparent' ? `background-color: ${i.bg};` : '',
      i.margin !== '0px' ? `margin: ${i.margin};` : '',
      i.padding !== '0px' ? `padding: ${i.padding};` : '',
      i.radius !== '0px' ? `border-radius: ${i.radius};` : '',
    ]
      .filter(Boolean)
      .join('\n');
  }

  // ------------------------------------------------------------ measuring
  function measureLines(a, b) {
    const lines = [];
    const inside = (o, i) => i.left >= o.left && i.right <= o.right && i.top >= o.top && i.bottom <= o.bottom;
    if (inside(a, b) || inside(b, a)) {
      const [o, i] = inside(a, b) ? [a, b] : [b, a];
      const cx = i.left + i.width / 2;
      const cy = i.top + i.height / 2;
      lines.push({ x1: cx, y1: o.top, x2: cx, y2: i.top });
      lines.push({ x1: cx, y1: i.bottom, x2: cx, y2: o.bottom });
      lines.push({ x1: o.left, y1: cy, x2: i.left, y2: cy });
      lines.push({ x1: i.right, y1: cy, x2: o.right, y2: cy });
    } else {
      const midY = Math.max(a.top, b.top) < Math.min(a.bottom, b.bottom) ? (Math.max(a.top, b.top) + Math.min(a.bottom, b.bottom)) / 2 : b.top + b.height / 2;
      const midX = Math.max(a.left, b.left) < Math.min(a.right, b.right) ? (Math.max(a.left, b.left) + Math.min(a.right, b.right)) / 2 : b.left + b.width / 2;
      if (b.left >= a.right) lines.push({ x1: a.right, y1: midY, x2: b.left, y2: midY });
      else if (a.left >= b.right) lines.push({ x1: b.right, y1: midY, x2: a.left, y2: midY });
      if (b.top >= a.bottom) lines.push({ x1: midX, y1: a.bottom, x2: midX, y2: b.top });
      else if (a.top >= b.bottom) lines.push({ x1: midX, y1: b.bottom, x2: midX, y2: a.top });
    }
    return lines.filter((l) => Math.abs(l.x2 - l.x1) + Math.abs(l.y2 - l.y1) >= 1);
  }

  function drawMeasure(a, b) {
    measureBox.innerHTML = '';
    if (!a || !b || a === b) return;
    for (const l of measureLines(a.getBoundingClientRect(), b.getBoundingClientRect())) {
      const d = document.createElement('div');
      d.className = 'line';
      const horiz = l.y1 === l.y2;
      Object.assign(d.style, horiz
        ? { left: `${Math.min(l.x1, l.x2)}px`, top: `${l.y1}px`, width: `${Math.abs(l.x2 - l.x1)}px`, height: '1px' }
        : { left: `${l.x1}px`, top: `${Math.min(l.y1, l.y2)}px`, width: '1px', height: `${Math.abs(l.y2 - l.y1)}px` });
      const lbl = document.createElement('div');
      lbl.className = 'lbl';
      lbl.textContent = `${Math.round(Math.abs(horiz ? l.x2 - l.x1 : l.y2 - l.y1))}px`;
      Object.assign(lbl.style, { left: `${(l.x1 + l.x2) / 2}px`, top: `${(l.y1 + l.y2) / 2}px` });
      measureBox.append(d, lbl);
    }
  }

  function refresh() {
    if (locked) place(lockBox, locked.getBoundingClientRect());
    if (hovered && !paused) {
      const r = drawBoxes(hovered);
      showTip(hovered, r);
      drawMeasure(locked, hovered);
    }
  }

  // ------------------------------------------------------------ events
  const ours = (e) => e.composedPath().includes(host);

  function onMove(e) {
    if (paused || ours(e)) return;
    const el = e.target;
    if (!(el instanceof Element) || el === hovered) return;
    hovered = el;
    refresh();
    if (!locked) renderInfo(el);
    // Keep the panel away from the cursor.
    const pr = panel.getBoundingClientRect();
    if (e.clientX > pr.left - 20 && e.clientY > pr.top - 20 && e.clientX < pr.right + 20 && e.clientY < pr.bottom + 20) panel.classList.toggle('left');
  }

  function onClick(e) {
    if (ours(e) || paused) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    locked = e.target instanceof Element ? e.target : null;
    lockBox.hidden = !locked;
    if (locked) {
      place(lockBox, locked.getBoundingClientRect());
      renderInfo(locked);
    }
  }

  const swallow = (e) => {
    if (!ours(e) && !paused) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  function onKey(e) {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    if (locked) {
      locked = null;
      lockBox.hidden = true;
      measureBox.innerHTML = '';
      if (hovered) renderInfo(hovered);
    } else {
      destroy();
    }
  }

  async function pickColor() {
    if (!window.EyeDropper) {
      toast('Trình duyệt không hỗ trợ EyeDropper');
      return;
    }
    const visible = [...Object.values(layers), lockBox, tip, measureBox].map((x) => [x, x.hidden]);
    for (const [x] of visible) x.hidden = true;
    try {
      const { sRGBHex } = await new window.EyeDropper().open();
      const c = parseColor(sRGBHex) || { r: 0, g: 0, b: 0, a: 1 };
      const hex = toHex(c);
      const rgb = `rgb(${c.r}, ${c.g}, ${c.b})`;
      const hsl = toHsl(c);
      colorSec.hidden = false;
      colorSec.innerHTML = `
        <div class="k">Màu vừa lấy</div>
        <div class="big"><i class="sw" style="background:${hex}"></i>
          <div style="flex:1">
            <div class="row"><span>HEX</span><span class="copy" data-copy="${hex}">${hex}</span></div>
            <div class="row"><span>RGB</span><span class="copy" data-copy="${rgb}">${rgb}</span></div>
            <div class="row"><span>HSL</span><span class="copy" data-copy="${hsl}">${hsl}</span></div>
          </div></div>`;
      await copy(hex);
      const r = await chrome.storage.local.get('colorHistory');
      const list = [hex, ...(r.colorHistory || []).filter((x) => x !== hex)].slice(0, 24);
      await chrome.storage.local.set({ colorHistory: list });
    } catch {
      // user pressed Esc in the eyedropper
    } finally {
      for (const [x, wasHidden] of visible) x.hidden = wasHidden;
    }
  }

  panel.addEventListener('click', (e) => {
    const t = e.target.closest('[data-act],[data-copy]');
    if (!t) return;
    if (t.dataset.copy !== undefined) return copy(t.dataset.copy);
    const act = t.dataset.act;
    if (act === 'close') destroy();
    else if (act === 'pick') pickColor();
    else if (act === 'css' && locked) copy(cssText(locked));
    else if (act === 'pause') {
      paused = !paused;
      t.textContent = paused ? 'Tiếp tục' : 'Tạm dừng';
      for (const l of Object.values(layers)) l.hidden = paused;
      tip.hidden = paused;
      if (paused) measureBox.innerHTML = '';
    }
  });

  const onScroll = () => requestAnimationFrame(refresh);
  document.addEventListener('mousemove', onMove, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('mousedown', swallow, true);
  document.addEventListener('mouseup', swallow, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', onScroll);

  function destroy() {
    document.removeEventListener('mousemove', onMove, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('mousedown', swallow, true);
    document.removeEventListener('mouseup', swallow, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('resize', onScroll);
    host.remove();
    delete window.__pmtInspector;
  }

  for (const l of Object.values(layers)) l.hidden = true;
  document.documentElement.appendChild(host);
  window.__pmtInspector = { destroy };
})();
