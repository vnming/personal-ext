// PMT media picker ("Chỉ định" tab). Injected on demand into every frame of the tab
// (isolated world). Highlights the video, audio or image under the cursor, also when a
// player's overlay covers it; ↑/↓ switch between media stacked at that point. A click (or
// Enter) picks the media and sends what PMT needs to download it to the service worker
// ("pick:done"), which stops the picker in all frames and opens the popup. Esc cancels.
(() => {
  'use strict';
  if (window.__pmtMediaPick) window.__pmtMediaPick.destroy();

  const TOP = window === window.top;
  const MIN_IMG = 24; // smaller pictures are icons
  const MIN_BG = 40;
  const THUMB_W = 192;
  const IMG_EXT = /\.(jpe?g|png|webp|gif|avif|bmp|svg|heic|tiff?)(?:[?#]|$)/i;
  // Links of single videos yt-dlp understands (post, reel, watch page, embed…).
  const VIDEO_LINK =
    /youtube(?:-nocookie)?\.com\/(?:watch|shorts\/|live\/|embed\/)|youtu\.be\/|\/reels?\/|\/videos?\/|\/watch\/?\?|\/p\/[\w-]{5,}|\/tv\/[\w-]{5,}|\/status(?:es)?\/\d|vimeo\.com\/(?:video\/)?\d|dailymotion\.com\/video\/|\/story\.php|\/stories\//i;
  const LAZY_ATTRS = ['data-src', 'data-original', 'data-lazy-src', 'data-hi-res-src', 'data-full', 'data-full-src', 'data-zoom-image', 'data-large_image', 'data-large', 'data-orig-file'];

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

  // ------------------------------------------------------------ UI
  const host = document.createElement('pmt-media-pick');
  host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483646;pointer-events:none;';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `
  <style>
    *{box-sizing:border-box}
    .box{position:fixed;border:2px solid #14b8a6;background:rgba(20,184,166,.16);border-radius:4px;box-shadow:0 0 0 1px rgba(0,0,0,.35);pointer-events:none}
    .box.done{border-color:#22c55e;background:rgba(34,197,94,.24)}
    .lbl{position:absolute;left:-2px;bottom:100%;margin-bottom:4px;padding:2px 8px;border-radius:4px;background:#0f766e;color:#fff;font:600 12px/18px system-ui,"Segoe UI",sans-serif;white-space:nowrap}
    .box.inside .lbl{bottom:auto;top:4px;left:4px;margin:0}
    .bar{position:fixed;left:50%;bottom:20px;transform:translateX(-50%);display:flex;gap:12px;align-items:center;max-width:calc(100vw - 24px);padding:8px 8px 8px 14px;border-radius:10px;background:#0f172a;color:#e2e8f0;font:13px/1.4 system-ui,"Segoe UI",sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.35);pointer-events:auto}
    .bar.top{bottom:auto;top:20px}
    .bar b{color:#5eead4}
    .bar .keys{color:#94a3b8;font-size:12px;white-space:nowrap}
    .bar button{font:inherit;border:1px solid #334155;background:#1e293b;color:#e2e8f0;border-radius:6px;padding:3px 10px;cursor:pointer}
    .bar button:hover{background:#273449}
  </style>
  <div class="box" hidden><div class="lbl"></div></div>
  ${TOP ? '<div class="bar"><b>PMT</b><span class="msg">Di chuột lên video hoặc ảnh rồi bấm để chọn.</span><span class="keys">↑ ↓ đổi lớp · Esc huỷ</span><button type="button">Huỷ</button></div>' : ''}`;
  const box = root.querySelector('.box');
  const lbl = root.querySelector('.lbl');
  const bar = root.querySelector('.bar');
  const msg = root.querySelector('.msg');
  const cursor = document.createElement('style');
  cursor.textContent = 'html,html *{cursor:crosshair!important}';

  let cands = [];
  let idx = 0;
  let last = null; // last pointer position
  let busy = false;
  let msgTimer = null;

  function say(text) {
    if (!msg) return;
    msg.textContent = text;
    clearTimeout(msgTimer);
    msgTimer = setTimeout(() => (msg.textContent = 'Di chuột lên video hoặc ảnh rồi bấm để chọn.'), 2500);
  }

  // ------------------------------------------------------------ what is under the cursor
  /** Elements at a point, top first, including the inside of open shadow roots. */
  function stackAt(scope, x, y, out = [], seen = new Set()) {
    for (const el of scope.elementsFromPoint(x, y)) {
      if (seen.has(el) || el === host) continue;
      if (scope !== document && el.getRootNode() !== scope) continue;
      seen.add(el);
      if (el.shadowRoot) stackAt(el.shadowRoot, x, y, out, seen);
      out.push(el);
    }
    return out;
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

  function mediaOf(el) {
    const tag = el.tagName;
    if (tag === 'VIDEO') return { el, kind: 'video' };
    if (tag === 'AUDIO') return { el, kind: 'audio' };
    if (el === document.documentElement || el === document.body) return null;
    const r = el.getBoundingClientRect();
    if (tag === 'IMG') return r.width >= MIN_IMG && r.height >= MIN_IMG && (el.currentSrc || el.src) ? { el, kind: 'image' } : null;
    if (el instanceof SVGElement && tag.toLowerCase() === 'image') {
      const u = abs(el.getAttribute('href') || el.getAttribute('xlink:href'));
      return u ? { el, kind: 'image', svg: u } : null;
    }
    if (r.width < MIN_BG || r.height < MIN_BG) return null;
    const bg = bgUrls(el);
    return bg.length ? { el, kind: 'image', bg } : null;
  }

  function candidatesAt(x, y) {
    const stack = stackAt(document, x, y);
    // An embedded frame shows its own highlight (its picker runs in there).
    if (/^(IFRAME|FRAME|EMBED|OBJECT)$/.test(stack[0]?.tagName || '')) return [];
    const found = [];
    for (const el of stack) {
      const m = mediaOf(el);
      if (m) found.push(m);
      if (found.length >= 6) break;
    }
    // Some players make the <video> itself transparent to the mouse.
    for (const v of document.querySelectorAll('video')) {
      if (found.some((m) => m.el === v)) continue;
      const r = v.getBoundingClientRect();
      if (r.width >= 20 && r.height >= 20 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom && getComputedStyle(v).visibility !== 'hidden') found.push({ el: v, kind: 'video' });
    }
    // A video first: images over a player are usually its cover picture.
    return [...found.filter((m) => m.kind !== 'image'), ...found.filter((m) => m.kind === 'image')];
  }

  function describe(c) {
    const el = c.el;
    if (c.kind !== 'image') {
      const bits = [c.kind === 'video' ? 'Video' : 'Audio'];
      if (el.videoWidth) bits.push(`${el.videoWidth}×${el.videoHeight}`);
      if (el.duration === Infinity) bits.push('trực tiếp');
      else if (el.duration > 0) bits.push(clock(el.duration));
      return bits.join(' · ');
    }
    const bits = [c.bg ? 'Ảnh nền' : 'Ảnh'];
    if (el.naturalWidth && !scaledBySrcset(el)) bits.push(`${el.naturalWidth}×${el.naturalHeight}`);
    const url = c.svg || c.bg?.[0] || el.currentSrc || el.src || '';
    const ext = /^data:image\/(\w+)/i.exec(url)?.[1] || IMG_EXT.exec(url)?.[1];
    if (ext) bits.push(ext.toUpperCase().replace('JPEG', 'JPG'));
    return bits.join(' · ');
  }

  /** With a srcset the browser reports a size scaled to the screen, not the file's. */
  const scaledBySrcset = (el) => el.hasAttribute('srcset') || el.parentElement?.tagName === 'PICTURE';

  function draw() {
    const c = cands[idx];
    if (!c || !c.el.isConnected) {
      box.hidden = true;
      return;
    }
    const r = c.el.getBoundingClientRect();
    const left = Math.max(0, r.left);
    const top = Math.max(0, r.top);
    const right = Math.min(innerWidth, r.right);
    const bottom = Math.min(innerHeight, r.bottom);
    Object.assign(box.style, { left: `${left}px`, top: `${top}px`, width: `${Math.max(0, right - left)}px`, height: `${Math.max(0, bottom - top)}px` });
    box.classList.toggle('inside', top < 28);
    lbl.textContent = describe(c) + (cands.length > 1 ? ` · ${idx + 1}/${cands.length} (↑ ↓)` : '');
    box.hidden = false;
  }

  function update() {
    if (!last || busy) return;
    const next = candidatesAt(last.x, last.y);
    const same = next.length === cands.length && next.every((c, i) => c.el === cands[i].el);
    if (!same) {
      cands = next;
      idx = 0;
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
        let depth = 0;
        while (k < s.length && (s[k] !== ',' || depth)) {
          if (s[k] === '(') depth++;
          if (s[k] === ')') depth--;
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

  function collect(c) {
    const el = c.el;
    const r = el.getBoundingClientRect();
    const out = { kind: c.kind, title: document.title || '', shown: { w: Math.round(r.width), h: Math.round(r.height) } };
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
        thumb: c.kind === 'video' ? frameOf(el) : '',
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

  async function pick() {
    const c = cands[idx];
    if (!c) {
      say('Không có video hoặc ảnh ở đây.');
      return;
    }
    busy = true;
    box.classList.add('done');
    lbl.textContent = 'Đã chọn ✓';
    let info;
    try {
      info = collect(c);
    } catch (e) {
      busy = false;
      box.classList.remove('done');
      say(`Không đọc được media này: ${e.message}`);
      return;
    }
    await send({ type: 'pick:done', info });
    setTimeout(destroy, 400);
  }

  function cancel() {
    send({ type: 'pick:cancel' });
    destroy();
  }

  // ------------------------------------------------------------ events
  const ours = (e) => e.composedPath().includes(host);
  let raf = 0;
  const later = () => {
    if (!raf) raf = requestAnimationFrame(() => ((raf = 0), update()));
  };

  function onMove(e) {
    if (ours(e)) return;
    last = { x: e.clientX, y: e.clientY };
    later();
    if (bar) {
      const br = bar.getBoundingClientRect();
      if (e.clientX > br.left - 30 && e.clientX < br.right + 30 && e.clientY > br.top - 30 && e.clientY < br.bottom + 30) bar.classList.toggle('top');
    }
  }

  function onOut(e) {
    // Pointer left this document (into a frame or out of the window).
    if (!e.relatedTarget || /^(IFRAME|FRAME)$/.test(e.relatedTarget.tagName)) {
      last = null;
      cands = [];
      box.hidden = true;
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
    last = { x: e.clientX, y: e.clientY };
    update();
    pick();
  }

  function onKey(e) {
    if (busy) return;
    if (e.key === 'Escape') {
      swallow(e);
      cancel();
    } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && cands.length) {
      swallow(e);
      idx = (idx + (e.key === 'ArrowDown' ? 1 : cands.length - 1)) % cands.length;
      draw();
    } else if (e.key === 'Enter' && cands.length) {
      swallow(e);
      pick();
    }
  }

  const onScroll = () => later();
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

  document.documentElement.appendChild(host);
  (document.head || document.documentElement).appendChild(cursor);
  window.__pmtMediaPick = { destroy };
})();
