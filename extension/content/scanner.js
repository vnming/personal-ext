// DOM scanner, injected on demand by the popup into every frame (isolated world).
// Finds images (img, srcset, picture, lazy-load attributes, CSS backgrounds, posters,
// links to image files, meta tags) and <video>/<audio> sources, including inside open
// shadow roots. For each <video> that has a picture it also takes a small preview frame
// (canvas; not possible for cross-origin videos without CORS). The value of the last
// expression is returned to the popup.
(() => {
  const MAX_ELEMENTS = 15000;
  const MAX_BG_CHECKS = 4000;
  const MAX_IMAGES = 1500;
  const base = document.baseURI;
  const IMG_EXT = /\.(jpe?g|png|webp|gif|avif|bmp|svg|heic|tiff?)(?:[?#]|$)/i;
  const VID_EXT = /\.(mp4|m4v|webm|mov|mkv|ogv|mp3|m4a|ogg|wav|flac)(?:[?#]|$)/i;
  const LAZY_ATTRS = ['data-src', 'data-original', 'data-lazy-src', 'data-lazy', 'data-url', 'data-hi-res-src', 'data-full', 'data-full-src', 'data-zoom-image', 'data-large_image', 'data-large', 'data-orig-file', 'data-image', 'data-bg', 'data-background'];

  const abs = (u) => {
    if (!u) return '';
    try {
      const x = new URL(String(u).trim(), base);
      return /^(https?|data):$/.test(x.protocol) ? x.href : '';
    } catch {
      return '';
    }
  };

  const images = new Map();
  const videos = new Map();
  const blobVideos = [];

  function addImg(raw, info = {}) {
    const url = abs(raw);
    if (!url) return;
    if (url.startsWith('data:') && (url.length < 1500 || url.length > 8e6 || !/^data:image\//i.test(url))) return;
    const cur = images.get(url);
    if (cur) {
      cur.w = Math.max(cur.w, info.w || 0);
      cur.h = Math.max(cur.h, info.h || 0);
      return;
    }
    if (images.size >= MAX_IMAGES) return;
    images.set(url, { url, w: info.w || 0, h: info.h || 0, alt: String(info.alt || '').slice(0, 120), source: info.source || 'img' });
  }

  function addVideo(raw, info = {}) {
    const url = abs(raw);
    if (!url || url.startsWith('data:')) return;
    const cur = videos.get(url);
    if (cur) {
      if (!cur.thumb && info.thumb) cur.thumb = info.thumb;
      return;
    }
    videos.set(url, { url, kind: info.kind || 'video', w: info.w || 0, h: info.h || 0, duration: info.duration || 0, poster: abs(info.poster), thumb: info.thumb || '', source: info.source || 'video' });
  }

  const THUMB_W = 192;
  /** A small JPEG of the frame the video shows now; '' when there is none, it is black, or the canvas is tainted. */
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
      if (n && sum / (n * 3) < 6) return ''; // a black frame (not started yet) is no preview
      return c.toDataURL('image/jpeg', 0.75);
    } catch {
      return '';
    }
  }

  /** Picks the largest candidate of a srcset (handles commas inside URLs). */
  function bestFromSrcset(s) {
    if (!s) return null;
    const cands = [];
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
        cands.push({ url, score: w ? parseFloat(w[1]) : x ? parseFloat(x[1]) * 1000 : 1, w: w ? parseFloat(w[1]) : 0 });
      }
      i = j;
    }
    cands.sort((a, b) => b.score - a.score);
    return cands[0] || null;
  }

  function* walk(root) {
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let n;
    while ((n = tw.nextNode())) {
      yield n;
      if (n.shadowRoot) yield* walk(n.shadowRoot);
    }
  }

  let count = 0;
  let bgChecks = 0;
  for (const el of walk(document)) {
    if (++count > MAX_ELEMENTS) break;
    const tag = el.tagName;
    if (tag === 'IMG') {
      const w = el.naturalWidth;
      const h = el.naturalHeight;
      addImg(el.currentSrc || el.src, { w, h, alt: el.alt, source: 'img' });
      const best = bestFromSrcset(el.getAttribute('srcset') || el.getAttribute('data-srcset'));
      if (best) addImg(best.url, { w: best.w, alt: el.alt, source: 'srcset' });
      for (const a of LAZY_ATTRS) {
        const v = el.getAttribute(a);
        if (v && !v.startsWith('{')) addImg(v, { alt: el.alt, source: 'lazy' });
      }
    } else if (tag === 'SOURCE') {
      const p = el.parentElement?.tagName;
      if (p === 'PICTURE') {
        const best = bestFromSrcset(el.getAttribute('srcset') || el.getAttribute('data-srcset'));
        if (best) addImg(best.url, { w: best.w, source: 'srcset' });
      } else if (p === 'VIDEO' || p === 'AUDIO') {
        const src = el.getAttribute('src');
        if (src && !src.startsWith('blob:')) addVideo(src, { kind: p === 'AUDIO' ? 'audio' : 'video', source: 'source' });
      }
    } else if (tag === 'VIDEO' || tag === 'AUDIO') {
      const src = el.currentSrc || el.src;
      const info = { kind: tag === 'AUDIO' ? 'audio' : 'video', w: el.videoWidth || 0, h: el.videoHeight || 0, duration: Number.isFinite(el.duration) ? el.duration : 0, poster: el.poster };
      if (tag === 'VIDEO') info.thumb = frameOf(el);
      if (src && src.startsWith('blob:')) {
        const r = el.getBoundingClientRect();
        blobVideos.push({ src, w: info.w, h: info.h, duration: info.duration, thumb: info.thumb, poster: abs(el.poster), area: Math.round(r.width * r.height) });
      } else if (src) addVideo(src, info);
      if (el.poster) addImg(el.poster, { source: 'poster' });
    } else if (tag === 'A') {
      const href = el.getAttribute('href');
      if (href && IMG_EXT.test(href)) addImg(href, { source: 'link' });
      else if (href && VID_EXT.test(href)) addVideo(href, { kind: /\.(mp3|m4a|ogg|wav|flac)/i.test(href) ? 'audio' : 'video', source: 'link' });
    } else if (tag === 'INPUT' && el.type === 'image' && el.src) {
      addImg(el.src, { source: 'img' });
    } else if (tag === 'image' || tag === 'IMAGE') {
      addImg(el.getAttribute('href') || el.getAttribute('xlink:href'), { source: 'svg' });
    }

    if (bgChecks < MAX_BG_CHECKS && tag !== 'IMG' && tag !== 'SCRIPT' && tag !== 'STYLE') {
      const r = el.getBoundingClientRect();
      if (r.width >= 40 && r.height >= 40) {
        bgChecks++;
        const bg = getComputedStyle(el).backgroundImage;
        if (bg && bg !== 'none') {
          for (const m of bg.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/g)) addImg(m[2], { source: 'bg', w: 0, h: 0 });
        }
      }
    }
  }

  const meta = (sel) => [...document.querySelectorAll(sel)].map((m) => m.getAttribute('content') || m.getAttribute('href')).filter(Boolean);
  for (const u of meta('meta[property="og:image"],meta[property="og:image:url"],meta[property="og:image:secure_url"],meta[name="twitter:image"],meta[name="twitter:image:src"],link[rel="image_src"],meta[itemprop="image"]')) addImg(u, { source: 'meta' });
  for (const u of meta('meta[property="og:video"],meta[property="og:video:url"],meta[property="og:video:secure_url"],meta[itemprop="contentUrl"]')) {
    if (VID_EXT.test(u) || /\.m3u8|\.mpd/i.test(u)) addVideo(u, { source: 'meta' });
  }

  return {
    frameUrl: location.href,
    title: document.title,
    images: [...images.values()],
    videos: [...videos.values()],
    blobVideos,
  };
})();
