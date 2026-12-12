// Preview frames for videos the page does not show with a usable picture.
// Runs in the popup. An extension page with the <all_urls> host permission may read
// cross-origin media requested in CORS mode, so the frame can be drawn on a canvas; the
// page's Referer is added by the service worker's header rule for extension requests.
import { parseM3U8 } from '../lib/hls.js';

const W = 192;

/** A small JPEG of the frame shown now; '' for a black frame. Throws for a tainted canvas. */
function drawFrame(v) {
  const c = document.createElement('canvas');
  c.width = W;
  c.height = Math.max(1, Math.min(W * 2, Math.round((W * v.videoHeight) / v.videoWidth)));
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(v, 0, 0, c.width, c.height);
  const px = ctx.getImageData(0, 0, c.width, c.height).data;
  let sum = 0;
  let n = 0;
  for (let i = 0; i < px.length; i += 4 * 97) {
    sum += px[i] + px[i + 1] + px[i + 2];
    n++;
  }
  if (n && sum / (n * 3) < 6) return '';
  return c.toDataURL('image/jpeg', 0.75);
}

/**
 * Loads a video in a hidden element and takes a frame at about 10% of its length
 * (once more at 30% if that frame is black).
 * @param {string} url
 * @param {{cors?: boolean, timeout?: number, at?: number}} [o] at: seconds; 0 = first frame
 * @returns {Promise<{w: number, h: number, d: number, thumb: string} | null>} null: not loadable
 */
export function videoFrame(url, { cors = true, timeout = 10000, at } = {}) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.muted = true;
    v.preload = 'auto';
    v.playsInline = true;
    if (cors) v.crossOrigin = 'anonymous';
    let meta = null;
    let retried = false;
    let finished = false;
    const done = (r) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      v.removeAttribute('src');
      v.load();
      resolve(r);
    };
    const timer = setTimeout(() => done(meta && { ...meta, thumb: '' }), timeout);
    const grab = () => {
      if (finished || !meta || v.seeking || v.readyState < 2) return;
      if (!meta.w) return done({ ...meta, thumb: '' }); // audio only
      let thumb = '';
      try {
        thumb = drawFrame(v);
      } catch {
        return done({ ...meta, thumb: '' }); // tainted: no CORS access
      }
      if (!thumb && !retried && meta.d > 2) {
        retried = true;
        v.currentTime = Math.min(meta.d * 0.3, 60);
        return;
      }
      done({ ...meta, thumb });
    };
    v.onloadedmetadata = () => {
      const d = Number.isFinite(v.duration) ? v.duration : 0;
      meta = { w: v.videoWidth, h: v.videoHeight, d };
      const t = at ?? (d ? Math.min(d * 0.1, 15) : 0);
      if (t > 0.05 && meta.w) v.currentTime = t;
      else grab();
    };
    v.onseeked = grab;
    v.onloadeddata = grab;
    v.oncanplay = grab;
    v.onerror = () => done(meta && { ...meta, thumb: '' });
    v.src = url;
  });
}

async function fetchText(url) {
  const r = await fetch(url, { credentials: 'include' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
}

/** Bytes of one playlist resource (with its byte range), refusing anything above max bytes. */
async function fetchBytes(ref, max) {
  const headers = ref.byterange ? { Range: `bytes=${ref.byterange.offset}-${ref.byterange.offset + ref.byterange.length - 1}` } : {};
  const r = await fetch(ref.url, { credentials: 'include', headers });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const len = +r.headers.get('content-length') || 0;
  if (len > max) {
    r.body?.cancel().catch(() => {});
    throw new Error('too big');
  }
  const reader = r.body.getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      reader.cancel().catch(() => {});
      throw new Error('too big');
    }
    parts.push(value);
  }
  return new Blob(parts);
}

/**
 * A frame of an HLS stream without its player: the init segment plus one media segment of the
 * smallest rendition, played as a short MP4. Only fMP4 streams (the browser cannot decode
 * MPEG-TS) without encryption.
 * @returns {Promise<{w: number, h: number, thumb: string} | null>}
 */
export async function hlsFrame(url, { maxBytes = 12e6 } = {}) {
  let pl = parseM3U8(await fetchText(url), url);
  if (pl.type === 'master') {
    if (pl.drm) return null;
    const vs = pl.variants.filter((v) => v.url);
    const sized = vs.filter((v) => v.height >= 240).sort((a, b) => a.height - b.height || a.bandwidth - b.bandwidth);
    const pick = sized[0] || [...vs].sort((a, b) => a.bandwidth - b.bandwidth)[0];
    if (!pick) return null;
    url = pick.url;
    pl = parseM3U8(await fetchText(url), url);
  }
  if (pl.type !== 'media' || pl.encrypted || !pl.map || !pl.segments.length) return null;
  const seg = pl.segments[Math.min(pl.segments.length - 1, Math.floor(pl.segments.length * 0.1))];
  const [init, data] = await Promise.all([fetchBytes(pl.map, 2e6), fetchBytes(seg, maxBytes)]);
  const blobUrl = URL.createObjectURL(new Blob([init, data], { type: 'video/mp4' }));
  try {
    const r = await videoFrame(blobUrl, { cors: false, at: 0 });
    return r?.thumb ? { w: r.w, h: r.h, thumb: r.thumb } : null;
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}
