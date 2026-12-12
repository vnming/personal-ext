// PMT element picker for the "Chỉ định" tab, modelled on the browser's "Select an element"
// tool (DevTools, Ctrl+Shift+C). Injected on demand into every frame of the tab (isolated
// world). The element under the cursor gets the box-model highlight (margin, border, padding,
// content) and a tooltip with its selector, size and the media it holds; the media that will
// be included get a dashed outline. ↑ selects the parent element, ↓ goes back down, a click
// or Enter selects, Esc cancels.
//
// Media of a selection: the media inside the element (video, audio, images, CSS backgrounds,
// also in open shadow roots), plus a video the element covers at the clicked point (player
// overlays), plus covered images when the element holds no media at all.
//
// After a pick a small listener stays in the frame, so the popup can move the selection along
// the element's ancestors ("pick:collect") and highlight one of them ("pick:highlight").
(() => {
  'use strict';
  if (window.__pmtMediaPick) window.__pmtMediaPick.destroy();

  const TOP = window === window.top;
  const MIN_IMG = 24; // smaller pictures are icons
  const MIN_BG = 40;
  const THUMB_W = 192;
  const MAX_MEDIA = 60;
  const MAX_THUMBS = 6;
  const MAX_PATH = 40;
  const IMG_EXT = /\.(jpe?g|png|webp|gif|avif|bmp|svg|heic|tiff?)(?:[?#]|$)/i;
  // Links of single videos yt-dlp understands (post, reel, watch page, embed…).
  const VIDEO_LINK =
    /youtube(?:-nocookie)?\.com\/(?:watch|shorts\/|live\/|embed\/)|youtu\.be\/|\/reels?\/|\/videos?\/|\/watch\/?\?|\/p\/[\w-]{5,}|\/tv\/[\w-]{5,}|\/status(?:es)?\/\d|vimeo\.com\/(?:video\/)?\d|dailymotion\.com\/video\/|\/story\.php|\/stories\//i;
  const LAZY_ATTRS = ['data-src', 'data-original', 'data-lazy-src', 'data-hi-res-src', 'data-full', 'data-full-src', 'data-zoom-image', 'data-large_image', 'data-large', 'data-orig-file'];
  const HINT = 'Di chuột lên phần tử · ↑ phần tử cha · ↓ quay lại · bấm hoặc Enter để chọn · Esc huỷ';

  const abs = (u) => {
    if (!u) return '';
    try {
      const x = new URL(String(u).trim(), document.baseURI);
      if (/^https?:$/.test(x.protocol)) return x.href;
      return x.protocol === 'data:' && /^data:image\//i.test(x.href) && x.href.length < 1.5e6 ? x.href : '';
    } catch {
      return '';
    }
  };
  const send = (msg) => {
    try {
      return chrome.runtime.sendMessage(msg).catch(() => null);
    } catch {
      return Promise.resolve(null); // extension reloaded: context invalidated
    }
  };
  const clock = (s) => {
    s = Math.round(s);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const ss = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
  };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

  // ------------------------------------------------------------ elements
  /** Parent element, also across an open shadow root's boundary. */
  function parentOf(el) {
    if (el.parentElement) return el.parentElement;
    const r = el.getRootNode();
    return r instanceof ShadowRoot ? r.host : null;
  }

  /** Elements from <html> down to el (at most MAX_PATH, the deepest kept). */
  function pathTo(el) {
    const out = [];
    for (let x = el; x; x = parentOf(x)) out.unshift(x);
    return out.slice(-MAX_PATH);
  }

  function describe(el) {
    const r = el.getBoundingClientRect();
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean) : [...(el.classList || [])];
    return { tag: el.tagName.toLowerCase(), id: (el.id || '').slice(0, 60), cls: cls.slice(0, 3).map((c) => c.slice(0, 40)), w: Math.round(r.width), h: Math.round(r.height) };
  }

  /** Elements at a point, top first, including the inside of open shadow roots. */
  function stackAt(scope, x, y, out = [], seen = new Set()) {
    for (const el of scope.elementsFromPoint(x, y)) {
      if (seen.has(el) || el === host || el === hl.host) continue;
      if (scope !== document && el.getRootNode() !== scope) continue;
      seen.add(el);
      if (el.shadowRoot) stackAt(el.shadowRoot, x, y, out, seen);
      out.push(el);
    }
    return out;
  }

  function* descendants(root, limit) {
    let n = 0;
    const walk = function* (scope) {
      const tw = document.createTreeWalker(scope, NodeFilter.SHOW_ELEMENT);
      let x;
      while ((x = tw.nextNode())) {
        if (++n > limit) return;
        yield x;
        if (x.shadowRoot) yield* walk(x.shadowRoot);
      }
    };
    if (root.shadowRoot) yield* walk(root.shadowRoot);
    yield* walk(root);
  }

  function bgUrls(el) {
    const out = [];
    for (const pseudo of [null, '::before', '::after']) {
      const v = getComputedStyle(el, pseudo).backgroundImage;
      if (!v || v === 'none') continue;
      for (const m of v.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/g)) {
        const u = abs(m[2]);
        if (u && !out.includes(u)) out.push(u);
      }
    }
    return out;
  }

  /** The element as a media item, or null. `budget.bg` limits CSS background checks. */
  function mediaOf(el, budget) {
    const tag = el.tagName;
    if (tag === 'VIDEO') return { el, kind: 'video' };
    if (tag === 'AUDIO') return { el, kind: 'audio' };
    if (el === document.documentElement || el === document.body) return null;
    if (tag === 'IMG') {
      const r = el.getBoundingClientRect();
      const big = (r.width >= MIN_IMG && r.height >= MIN_IMG) || (el.naturalWidth >= MIN_IMG && el.naturalHeight >= MIN_IMG);
      return big && (el.currentSrc || el.src) ? { el, kind: 'image' } : null;
    }
    if (el instanceof SVGElement && tag.toLowerCase() === 'image') {
      const u = abs(el.getAttribute('href') || el.getAttribute('xlink:href'));
      return u ? { el, kind: 'image', svg: u } : null;
    }
    if (budget.bg <= 0 || /^(SCRIPT|STYLE|LINK|META|NOSCRIPT|TEMPLATE|SOURCE|TRACK|BR)$/.test(tag)) return null;
    const r = el.getBoundingClientRect();
    if (r.width < MIN_BG || r.height < MIN_BG) return null;
    budget.bg--;
    const bg = bgUrls(el);
    return bg.length ? { el, kind: 'image', bg } : null;
  }

  /** Media inside el (el included). Light limits while hovering, larger ones for a pick. */
  function mediaIn(el, full) {
    const budget = { bg: full ? 1500 : 250 };
    const found = [];
    const self = mediaOf(el, budget);
    if (self) found.push(self);
    for (const x of descendants(el, full ? 8000 : 2500)) {
      const m = mediaOf(x, budget);
      if (m) found.push(m);
      if (found.length >= MAX_MEDIA) break;
    }
    return found;
  }

  const contains = (a, b) => {
    for (let x = b; x; x = parentOf(x)) if (x === a) return true;
    return false;
  };

  /** Media at a point, top first: what the element there may cover. */
  function mediaAt(point) {
    if (!point) return [];
    const budget = { bg: 20 };
    const found = [];
    for (const x of stackAt(document, point.x, point.y)) {
      const m = mediaOf(x, budget);
      if (m) found.push(m);
    }
    // Players that make the <video> itself transparent to the mouse.
    for (const v of document.querySelectorAll('video')) {
      if (found.some((m) => m.el === v)) continue;
      const r = v.getBoundingClientRect();
      if (r.width >= 20 && r.height >= 20 && point.x >= r.left && point.x <= r.right && point.y >= r.top && point.y <= r.bottom && getComputedStyle(v).visibility !== 'hidden') found.push({ el: v, kind: 'video' });
    }
    return found;
  }

  /**
   * Media of a selection: what el holds, plus what it covers at the clicked point (see the
   * header). `at` is mediaAt(point), taken when the point was clicked: it stays right when the
   * page scrolls later.
   */
  function scopeOf(el, at, full, own = mediaIn(el, full)) {
    const out = own.map((m) => ({ ...m, under: false }));
    for (const m of at) {
      if (contains(el, m.el) || out.some((o) => o.el === m.el)) continue;
      if (m.kind !== 'image' || !own.length) out.push({ ...m, under: true });
    }
    // Videos and audio first, then pictures; one entry per element.
    return [...out.filter((m) => m.kind !== 'image'), ...out.filter((m) => m.kind === 'image')].slice(0, MAX_MEDIA);
  }

  function countText(list) {
    const v = list.filter((m) => m.kind === 'video').length;
    const a = list.filter((m) => m.kind === 'audio').length;
    const i = list.filter((m) => m.kind === 'image').length;
    const under = list.some((m) => m.under) && !list.some((m) => !m.under);
    const parts = [v ? `${v} video` : '', a ? `${a} audio` : '', i ? `${i} ảnh` : ''].filter(Boolean);
    return parts.length ? `${parts.join(' · ')}${under ? ' (bên dưới)' : ''}` : '';
  }

  // ------------------------------------------------------------ highlight (shared with the keeper)
  const BOX_CSS = `
    *{box-sizing:border-box}
    .ring{position:fixed;pointer-events:none;border-style:solid}
    .m{border-color:rgba(246,178,107,.66)}
    .b{border-color:rgba(255,229,153,.66)}
    .p{border-color:rgba(147,196,125,.55)}
    .c{background:rgba(111,168,220,.66);border:0}
    .media{position:fixed;pointer-events:none;outline:2px dashed #0d9488;outline-offset:-2px;background:rgba(13,148,136,.08)}
    .media.under{outline-color:#7c3aed;background:rgba(124,58,237,.08)}
    .tip{position:fixed;pointer-events:none;max-width:min(480px,calc(100vw - 16px));padding:5px 9px;border-radius:4px;background:#fff;color:#222;font:12px/1.5 Menlo,Consolas,"Segoe UI",monospace;box-shadow:0 1px 6px rgba(0,0,0,.35);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .tip .tag{color:#881280;font-weight:600}.tip .id{color:#1a1aa6}.tip .cls{color:#994500}.tip .dim{color:#666;margin-left:10px}
    .tip .med{color:#0f766e;font-family:system-ui,"Segoe UI",sans-serif;font-weight:600}.tip .none{color:#888;font-family:system-ui,"Segoe UI",sans-serif}
    .done .c{background:rgba(34,197,94,.55)}`;

  /** Box model of el (margin, border, padding, content) like the browser's inspector. */
  function drawBox(root, el) {
    const [m, b, p, c] = ['m', 'b', 'p', 'c'].map((k) => root.querySelector(`.ring.${k}`));
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const n = (k) => parseFloat(cs.getPropertyValue(k)) || 0;
    const side = (pre, post = '') => ['top', 'right', 'bottom', 'left'].map((s) => Math.max(0, n(`${pre}-${s}${post}`)));
    const [mt, mr, mb, ml] = side('margin');
    const [bt, br, bb, bl] = side('border', '-width');
    const [pt, pr, pb, pl] = side('padding');
    const place = (x, left, top, w, h, widths) => {
      Object.assign(x.style, { left: `${left}px`, top: `${top}px`, width: `${Math.max(0, w)}px`, height: `${Math.max(0, h)}px` });
      if (widths) x.style.borderWidth = widths.map((v) => `${v}px`).join(' ');
      x.hidden = false;
    };
    place(m, r.left - ml, r.top - mt, r.width + ml + mr, r.height + mt + mb, [mt, mr, mb, ml]);
    place(b, r.left, r.top, r.width, r.height, [bt, br, bb, bl]);
    place(p, r.left + bl, r.top + bt, r.width - bl - br, r.height - bt - bb, [pt, pr, pb, pl]);
    place(c, r.left + bl + pl, r.top + bt + pt, r.width - bl - br - pl - pr, r.height - bt - bb - pt - pb);
    return r;
  }

  function tipHtml(d, media) {
    const sel = `<span class="tag">${esc(d.tag)}</span>${d.id ? `<span class="id">#${esc(d.id)}</span>` : ''}${d.cls.length ? `<span class="cls">.${d.cls.map(esc).join('.')}</span>` : ''}`;
    const count = media ? countText(media) : '';
    return `${sel}<span class="dim">${d.w} × ${d.h}</span><br>${media ? (count ? `<span class="med">▶ ${esc(count)}</span>` : '<span class="none">Không có video hay ảnh</span>') : ''}`;
  }

  function placeTip(tip, r) {
    tip.hidden = false;
    const tr = tip.getBoundingClientRect();
    let top = r.top - tr.height - 6;
    if (top < 4) top = r.bottom + 6;
    if (top + tr.height > innerHeight - 4) top = Math.max(4, Math.min(innerHeight - tr.height - 4, r.top + 4));
    tip.style.left = `${Math.min(Math.max(4, r.left), Math.max(4, innerWidth - tr.width - 4))}px`;
    tip.style.top = `${top}px`;
  }

  function makeLayer(tag, withBar) {
    const h = document.createElement(tag);
    h.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483646;pointer-events:none;';
    const root = h.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>${BOX_CSS}${withBar ? BAR_CSS : ''}</style>
      <div class="boxes"><div class="ring m" hidden></div><div class="ring b" hidden></div><div class="ring p" hidden></div><div class="ring c" hidden></div></div>
      <div class="marks"></div><div class="tip" hidden></div>
      ${withBar ? `<div class="bar"><b>PMT</b><span class="msg">${HINT}</span><button type="button">Huỷ</button></div>` : ''}`;
    return { host: h, root };
  }

  // ------------------------------------------------------------ picker UI
  const BAR_CSS = `
    .bar{position:fixed;left:50%;bottom:20px;transform:translateX(-50%);display:flex;gap:12px;align-items:center;max-width:calc(100vw - 24px);padding:8px 8px 8px 14px;border-radius:10px;background:#0f172a;color:#e2e8f0;font:13px/1.4 system-ui,"Segoe UI",sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.35);pointer-events:auto}
    .bar.top{bottom:auto;top:20px}
    .bar b{color:#5eead4}
    .bar button{font:inherit;border:1px solid #334155;background:#1e293b;color:#e2e8f0;border-radius:6px;padding:3px 10px;cursor:pointer}
    .bar button:hover{background:#273449}`;
  const { host, root } = makeLayer('pmt-media-pick', TOP);
  const boxes = root.querySelector('.boxes');
  const marks = root.querySelector('.marks');
  const tip = root.querySelector('.tip');
  const bar = root.querySelector('.bar');
  const msg = root.querySelector('.msg');
  const cursor = document.createElement('style');
  cursor.textContent = 'html,html *{cursor:crosshair!important}';
  // The keeper's highlight layer (after a pick); declared here so stackAt can skip it.
  const hl = window.__pmtPickHl || (window.__pmtPickHl = { host: null, root: null, timer: 0 });

  let path = []; // <html> … element under the cursor
  let depth = -1; // selected index in path
  let point = null; // last pointer position (viewport)
  let busy = false;
  let msgTimer = null;
  const cache = new WeakMap(); // element -> media inside (hover limits)

  function say(text) {
    if (!msg) return;
    msg.textContent = text;
    clearTimeout(msgTimer);
    msgTimer = setTimeout(() => (msg.textContent = HINT), 2500);
  }

  function hide() {
    for (const x of root.querySelectorAll('.ring')) x.hidden = true;
    marks.replaceChildren();
    tip.hidden = true;
  }

  function hoverScope(el) {
    let own = cache.get(el);
    if (!own) cache.set(el, (own = mediaIn(el, false)));
    return scopeOf(el, mediaAt(point), false, own); // covered media change with the point: cheap
  }

  function draw() {
    const el = path[depth];
    if (!el || !el.isConnected) return hide();
    const media = hoverScope(el);
    const r = drawBox(root, el);
    tip.innerHTML = tipHtml(describe(el), media);
    placeTip(tip, r);
    marks.replaceChildren(
      ...media.slice(0, 30).map((m) => {
        const mr = m.el.getBoundingClientRect();
        const d = document.createElement('div');
        d.className = `media${m.under ? ' under' : ''}`;
        Object.assign(d.style, { left: `${mr.left}px`, top: `${mr.top}px`, width: `${mr.width}px`, height: `${mr.height}px` });
        return d;
      }),
    );
  }

  function targetAt(x, y) {
    const top = stackAt(document, x, y)[0];
    // An embedded frame shows its own highlight (its picker runs in there).
    if (!top || /^(IFRAME|FRAME|EMBED|OBJECT)$/.test(top.tagName)) return null;
    return top;
  }

  function update() {
    if (!point || busy) return;
    const t = targetAt(point.x, point.y);
    if (!t) {
      path = [];
      depth = -1;
      return hide();
    }
    if (t !== path[path.length - 1]) {
      path = pathTo(t);
      depth = path.length - 1;
    }
    draw();
  }

  // ------------------------------------------------------------ what the popup needs
  /** A small JPEG of the frame the video shows now; '' when there is none or the canvas is tainted. */
  function frameOf(el) {
    try {
      if (!(el.readyState >= 2) || !el.videoWidth || !el.videoHeight) return '';
      const c = document.createElement('canvas');
      c.width = THUMB_W;
      c.height = Math.max(1, Math.min(THUMB_W * 2, Math.round((THUMB_W * el.videoHeight) / el.videoWidth)));
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(el, 0, 0, c.width, c.height);
      const px = ctx.getImageData(0, 0, c.width, c.height).data; // throws for a tainted canvas
      let sum = 0;
      let n = 0;
      for (let i = 0; i < px.length; i += 4 * 97) {
        sum += px[i] + px[i + 1] + px[i + 2];
        n++;
      }
      if (n && sum / (n * 3) < 6) return ''; // black frame: not started yet
      return c.toDataURL('image/jpeg', 0.75);
    } catch {
      return '';
    }
  }

  /** Largest candidate of a srcset (handles commas inside URLs; same parser as scanner.js). */
  function bestFromSrcset(s) {
    if (!s) return null;
    let best = null;
    let i = 0;
    while (i < s.length) {
      while (i < s.length && /[\s,]/.test(s[i])) i++;
      let j = i;
      while (j < s.length && !/\s/.test(s[j])) j++;
      let url = s.slice(i, j);
      let desc = '';
      if (url.endsWith(',')) {
        url = url.replace(/,+$/, '');
      } else {
        let k = j;
        let depthP = 0;
        while (k < s.length && (s[k] !== ',' || depthP)) {
          if (s[k] === '(') depthP++;
          if (s[k] === ')') depthP--;
          k++;
        }
        desc = s.slice(j, k).trim();
        j = k + 1;
      }
      if (url) {
        const w = desc.match(/(\d+(?:\.\d+)?)w/);
        const x = desc.match(/(\d+(?:\.\d+)?)x/);
        const score = w ? parseFloat(w[1]) : x ? parseFloat(x[1]) * 1000 : 1;
        if (!best || score > best.score) best = { url, w: w ? parseFloat(w[1]) : 0, score };
      }
      i = j;
    }
    return best;
  }

  /** Links around the media that point to a single video (its post, reel, watch page…). */
  function videoLinks(el, withNear) {
    const links = [];
    const near = [];
    const add = (to, a) => {
      const u = a?.href;
      if (typeof u === 'string' && /^https?:/i.test(u) && VIDEO_LINK.test(u) && !links.includes(u) && !near.includes(u)) to.push(u);
    };
    for (let a = el.closest('a[href]'); a; a = a.parentElement?.closest('a[href]')) add(links, a);
    if (withNear) {
      // The post around the media: grow while it holds no other video and stays close to its size.
      const r = el.getBoundingClientRect();
      const area = Math.max(1, r.width * r.height);
      let post = el;
      for (let i = 0; i < 14; i++) {
        const p = post.parentElement;
        if (!p || p === document.body || p === document.documentElement) break;
        const pr = p.getBoundingClientRect();
        if (pr.width * pr.height > area * 4 || p.querySelectorAll('video').length > 1) break;
        post = p;
      }
      if (post !== el) for (const a of [...post.querySelectorAll('a[href]')].slice(0, 300)) add(near, a);
    }
    return { links: links.slice(0, 6), near: near.slice(0, 6) };
  }

  /** The biggest visible video of this document: on a video page, the one the page is about. */
  function isMainVideo(el) {
    const area = (v) => {
      const r = v.getBoundingClientRect();
      return r.width * r.height;
    };
    const mine = area(el);
    return mine > 0 && [...document.querySelectorAll('video')].every((v) => v === el || area(v) <= mine);
  }

  /** With a srcset the browser reports a size scaled to the screen, not the file's. */
  const scaledBySrcset = (el) => el.hasAttribute('srcset') || el.parentElement?.tagName === 'PICTURE';

  function entryOf(c, withThumb) {
    const el = c.el;
    const r = el.getBoundingClientRect();
    const out = { kind: c.kind, under: !!c.under, shown: { w: Math.round(r.width), h: Math.round(r.height) } };
    if (c.kind !== 'image') {
      const raw = el.currentSrc || el.src || '';
      const { links, near } = videoLinks(el, true);
      const camera = typeof MediaStream !== 'undefined' && el.srcObject instanceof MediaStream;
      return Object.assign(out, {
        src: raw.startsWith('blob:') ? raw : abs(raw),
        blob: raw.startsWith('blob:'),
        stream: !raw && camera, // camera or call (WebRTC)
        mseWorker: !raw && !!el.srcObject && !camera, // media source fed from a worker
        sources: [...el.querySelectorAll('source')]
          .map((s) => ({ url: abs(s.getAttribute('src')), type: s.type || '', label: s.getAttribute('label') || s.getAttribute('title') || s.getAttribute('size') || s.getAttribute('res') || s.getAttribute('data-quality') || '' }))
          .filter((s) => s.url),
        poster: abs(el.poster),
        w: el.videoWidth || 0,
        h: el.videoHeight || 0,
        duration: Number.isFinite(el.duration) ? el.duration : 0,
        live: el.duration === Infinity,
        paused: el.paused,
        time: el.currentTime || 0,
        thumb: c.kind === 'video' && withThumb ? frameOf(el) : '',
        links,
        near,
        pageLink: VIDEO_LINK.test(location.href) && isMainVideo(el) ? location.href : '',
      });
    }
    const urls = [];
    const add = (u, how, w = 0, h = 0) => {
      const url = abs(u);
      if (url && !urls.some((x) => x.url === url)) urls.push({ url, how, w, h });
    };
    if (c.svg) add(c.svg, 'svg');
    else if (c.bg) for (const u of c.bg) add(u, 'bg');
    else {
      const scaled = scaledBySrcset(el);
      add(el.currentSrc || el.src, 'img', scaled ? 0 : el.naturalWidth, scaled ? 0 : el.naturalHeight);
      const best = bestFromSrcset(el.getAttribute('srcset') || el.getAttribute('data-srcset'));
      if (best) add(best.url, 'srcset', best.w);
      if (el.parentElement?.tagName === 'PICTURE') {
        for (const s of el.parentElement.querySelectorAll('source')) {
          const b = bestFromSrcset(s.getAttribute('srcset') || s.getAttribute('data-srcset'));
          if (b) add(b.url, 'srcset', b.w);
        }
      }
      for (const a of LAZY_ATTRS) {
        const v = el.getAttribute(a);
        if (v && !v.startsWith('{')) add(v, 'lazy');
      }
    }
    const a = el.closest('a[href]');
    if (a && IMG_EXT.test(a.getAttribute('href') || '')) add(a.href, 'link');
    return Object.assign(out, { urls, alt: el.getAttribute('alt') || el.getAttribute('aria-label') || '', links: videoLinks(el, false).links });
  }

  /** What "pick:done" / "pick:collect" carry for the element at path[d]. */
  function infoAt(p, d, at) {
    const el = p[d];
    let thumbs = 0;
    const media = scopeOf(el, at.filter((m) => m.el.isConnected), true).map((m) => entryOf(m, m.kind === 'video' && thumbs++ < MAX_THUMBS));
    return { title: document.title || '', el: describe(el), path: p.map(describe), depth: d, media };
  }

  async function select() {
    const el = path[depth];
    if (!el) {
      say('Không có phần tử nào ở đây.');
      return;
    }
    busy = true;
    boxes.classList.add('done');
    let info;
    let at = [];
    try {
      at = mediaAt(point);
      info = infoAt(path, depth, at);
    } catch (e) {
      busy = false;
      boxes.classList.remove('done');
      say(`Không đọc được phần tử này: ${e.message}`);
      return;
    }
    window.__pmtSel = { path, depth, at }; // the popup can move along this path later
    installKeeper();
    await send({ type: 'pick:done', info });
    setTimeout(destroy, 400);
  }

  function cancel() {
    send({ type: 'pick:cancel' });
    destroy();
  }

  // ------------------------------------------------------------ after the pick: keeper
  function hlShow(el) {
    if (!hl.host || !hl.host.isConnected) {
      const l = makeLayer('pmt-pick-hl', false);
      hl.host = l.host;
      hl.root = l.root;
      document.documentElement.appendChild(hl.host);
    }
    const r = drawBox(hl.root, el);
    const t = hl.root.querySelector('.tip');
    t.innerHTML = tipHtml(describe(el), null).replace(/<br>$/, '');
    placeTip(t, r);
    clearTimeout(hl.timer);
    hl.timer = setTimeout(hlHide, 4000);
  }

  function hlHide() {
    clearTimeout(hl.timer);
    hl.host?.remove();
    hl.host = null;
    hl.root = null;
  }

  function installKeeper() {
    try {
      if (window.__pmtKeeper) chrome.runtime.onMessage.removeListener(window.__pmtKeeper);
      window.__pmtKeeper = (m, _sender, reply) => {
        const sel = window.__pmtSel;
        if (!sel || !m || !/^pick:(collect|highlight|unhighlight)$/.test(m.type)) return false;
        if (m.type === 'pick:unhighlight') {
          hlHide();
          return false;
        }
        const d = Math.max(0, Math.min(sel.path.length - 1, Number(m.depth) || 0));
        const el = sel.path[d];
        if (!el?.isConnected) {
          if (m.type === 'pick:collect') reply({ error: 'Phần tử không còn trên trang (trang đã thay đổi). Hãy chọn lại.' });
          return false;
        }
        if (m.type === 'pick:highlight') {
          hlShow(el);
          return false;
        }
        try {
          sel.depth = d;
          reply({ info: infoAt(sel.path, d, sel.at) });
        } catch (e) {
          reply({ error: String(e?.message || e) });
        }
        return false;
      };
      chrome.runtime.onMessage.addListener(window.__pmtKeeper);
    } catch {}
  }

  // ------------------------------------------------------------ events
  const ours = (e) => e.composedPath().includes(host);
  let raf = 0;
  const later = () => {
    if (!raf) raf = requestAnimationFrame(() => ((raf = 0), update()));
  };

  function onMove(e) {
    if (ours(e)) return;
    point = { x: e.clientX, y: e.clientY };
    later();
    if (bar) {
      const br = bar.getBoundingClientRect();
      if (e.clientX > br.left - 30 && e.clientX < br.right + 30 && e.clientY > br.top - 30 && e.clientY < br.bottom + 30) bar.classList.toggle('top');
    }
  }

  function onOut(e) {
    // Pointer left this document (into a frame or out of the window).
    if (!e.relatedTarget || /^(IFRAME|FRAME)$/.test(e.relatedTarget.tagName)) {
      point = null;
      path = [];
      depth = -1;
      hide();
    }
  }

  function swallow(e) {
    if (ours(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  function onClick(e) {
    if (ours(e)) return;
    swallow(e);
    if (e.button !== 0 || busy) return;
    point = { x: e.clientX, y: e.clientY };
    const t = targetAt(point.x, point.y);
    // A click on the element shown keeps the level chosen with ↑ / ↓.
    if (t && t !== path[path.length - 1]) {
      path = pathTo(t);
      depth = path.length - 1;
    }
    select();
  }

  function onKey(e) {
    if (busy) return;
    if (e.key === 'Escape') {
      swallow(e);
      cancel();
    } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && path.length) {
      swallow(e);
      depth = e.key === 'ArrowUp' ? Math.max(0, depth - 1) : Math.min(path.length - 1, depth + 1);
      draw();
    } else if (e.key === 'Enter' && path.length) {
      swallow(e);
      select();
    }
  }

  const onScroll = () => {
    if (path[depth]) draw();
  };
  const onStop = (m) => {
    if (m?.type === 'pick:stop') destroy();
  };
  const SWALLOW = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'dblclick', 'auxclick'];
  window.addEventListener('mousemove', onMove, true);
  window.addEventListener('mouseout', onOut, true);
  window.addEventListener('click', onClick, true);
  for (const t of SWALLOW) window.addEventListener(t, swallow, true);
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', onScroll);
  bar?.querySelector('button').addEventListener('click', cancel);
  try {
    chrome.runtime.onMessage.addListener(onStop);
  } catch {}

  function destroy() {
    window.removeEventListener('mousemove', onMove, true);
    window.removeEventListener('mouseout', onOut, true);
    window.removeEventListener('click', onClick, true);
    for (const t of SWALLOW) window.removeEventListener(t, swallow, true);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('resize', onScroll);
    try {
      chrome.runtime.onMessage.removeListener(onStop);
    } catch {}
    cancelAnimationFrame(raf);
    clearTimeout(msgTimer);
    host.remove();
    cursor.remove();
    if (window.__pmtMediaPick?.destroy === destroy) delete window.__pmtMediaPick;
  }

  hlHide();
  document.documentElement.appendChild(host);
  (document.head || document.documentElement).appendChild(cursor);
  window.__pmtMediaPick = { destroy };
})();
