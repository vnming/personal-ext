// Offscreen document: things the service worker cannot do (Blob URLs, canvas work,
// long HLS segment downloads). Talks to the worker with chrome.runtime messages.
import { formatBytes, throttle, mapLimit, sleep } from '../lib/util.js';
import { muxFmp4 } from '../lib/mp4mux.js';

const REVOKE_AFTER_MS = 10 * 60e3;
const MAX_PART_PX = 16384; // max canvas side we rely on
const MAX_CANVAS_AREA = 200e6;

function blobUrl(blob, autoRevoke = true) {
  const url = URL.createObjectURL(blob);
  if (autoRevoke) setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MS);
  return url;
}

async function bitmapFromDataUrl(dataUrl) {
  const blob = await (await fetch(dataUrl)).blob();
  return createImageBitmap(blob);
}

const send = (msg) => chrome.runtime.sendMessage(msg).catch(() => {});

// ------------------------------------------------------------------ screenshots
const stitches = new Map();
let stitchSeq = 0;

function newPart(s, start) {
  const h = Math.max(1, Math.min(s.partH, s.totalPx - start));
  const canvas = new OffscreenCanvas(s.widthPx, h);
  return { canvas, ctx: canvas.getContext('2d'), start };
}

async function finalizePart(s, part, heightPx) {
  let canvas = part.canvas;
  if (heightPx < canvas.height) {
    const c2 = new OffscreenCanvas(s.widthPx, Math.max(1, heightPx));
    c2.getContext('2d').drawImage(canvas, 0, 0);
    canvas = c2;
  }
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  s.urls.push(blobUrl(blob));
}

const handlers = {
  async 'to-blob'({ dataUrl }) {
    const blob = await (await fetch(dataUrl)).blob();
    return { url: blobUrl(blob) };
  },

  async crop({ dataUrl, rect, dpr }) {
    const bmp = await bitmapFromDataUrl(dataUrl);
    const sx = Math.max(0, Math.round(rect.x * dpr));
    const sy = Math.max(0, Math.round(rect.y * dpr));
    const sw = Math.min(bmp.width - sx, Math.round(rect.w * dpr));
    const sh = Math.min(bmp.height - sy, Math.round(rect.h * dpr));
    if (sw <= 0 || sh <= 0) throw new Error('Vùng chọn rỗng');
    const c = new OffscreenCanvas(sw, sh);
    c.getContext('2d').drawImage(bmp, sx, sy, sw, sh, 0, 0, sw, sh);
    return { url: blobUrl(await c.convertToBlob({ type: 'image/png' })) };
  },

  async 'stitch-begin'({ width, height, dpr }) {
    const widthPx = Math.round(width * dpr);
    const s = {
      dpr,
      widthPx,
      totalPx: Math.round(height * dpr),
      partH: Math.min(MAX_PART_PX, Math.floor(MAX_CANVAS_AREA / widthPx)),
      urls: [],
      cur: null,
    };
    s.cur = newPart(s, 0);
    const id = ++stitchSeq;
    stitches.set(id, s);
    return { session: id };
  },

  async 'stitch-tile'({ session, dataUrl, y }) {
    const s = stitches.get(session);
    if (!s) throw new Error('Phiên ghép ảnh không tồn tại');
    const bmp = await bitmapFromDataUrl(dataUrl);
    const top = Math.round(y * s.dpr);
    const bottom = top + bmp.height;
    for (;;) {
      const cur = s.cur;
      const curEnd = cur.start + cur.canvas.height;
      if (bottom > cur.start && top < curEnd) cur.ctx.drawImage(bmp, 0, top - cur.start);
      if (bottom > curEnd && curEnd < s.totalPx) {
        await finalizePart(s, cur, cur.canvas.height);
        s.cur = newPart(s, curEnd);
        continue;
      }
      break;
    }
    bmp.close();
    return { ok: true };
  },

  async 'stitch-end'({ session, height }) {
    const s = stitches.get(session);
    if (!s) throw new Error('Phiên ghép ảnh không tồn tại');
    stitches.delete(session);
    const endPx = Math.min(s.totalPx, Math.round(height * s.dpr));
    await finalizePart(s, s.cur, Math.max(1, endPx - s.cur.start));
    return { urls: s.urls };
  },

  async revoke({ url }) {
    if (url?.startsWith('blob:')) URL.revokeObjectURL(url);
    return { ok: true };
  },

  async 'hls-start'(msg) {
    runHls(msg); // runs in background; progress is reported by messages
    return { ok: true };
  },

  async 'fetch-start'(msg) {
    runFetch(msg);
    return { ok: true };
  },

  async 'mux-start'(msg) {
    runMux(msg);
    return { ok: true };
  },

  async cancel({ jobId }) {
    controllers.get(jobId)?.abort();
    return { ok: true };
  },
};

const controllers = new Map(); // jobId -> AbortController

// ------------------------------------------------------------------ single file (Referer fallback)
async function runFetch({ jobId, url }) {
  const ctl = new AbortController();
  controllers.set(jobId, ctl);
  const t0 = performance.now();
  let got = 0;
  let total = 0;
  const report = throttle(() => {
    const sec = (performance.now() - t0) / 1000;
    send({ type: 'off:progress', jobId, done: got, total, speed: sec > 1 ? `${formatBytes(got / sec)}/s` : '' });
  }, 500);
  try {
    const r = await fetch(url, { credentials: 'include', signal: ctl.signal, cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    total = parseInt(r.headers.get('content-length') || '0', 10) || 0;
    const type = r.headers.get('content-type') || '';
    const reader = r.body.getReader();
    const parts = [];
    let chunks = [];
    let chunkBytes = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      chunkBytes += value.byteLength;
      got += value.byteLength;
      if (chunkBytes > 16 * 1024 * 1024) {
        parts.push(new Blob(chunks)); // lets Chrome move data out of the JS heap
        chunks = [];
        chunkBytes = 0;
      }
      report();
    }
    parts.push(new Blob(chunks));
    const blob = new Blob(parts, { type });
    send({ type: 'off:done', jobId, url: blobUrl(blob, false), size: blob.size });
  } catch (e) {
    const canceled = ctl.signal.aborted;
    send({ type: 'off:error', jobId, canceled, error: canceled ? '' : String(e?.message || e) });
  } finally {
    controllers.delete(jobId);
  }
}

// ------------------------------------------------------------------ DASH video + audio -> one MP4
const MUX_LIMIT = 1.8 * 1024 ** 3; // both tracks are held in memory while joining

/** Whole response body as one Uint8Array; onBytes(n, total) reports progress. */
async function fetchBytes(url, signal, onBytes) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(url, { credentials: 'include', signal, cache: 'no-store' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const total = parseInt(r.headers.get('content-length') || '0', 10) || 0;
      if (total > MUX_LIMIT) throw Object.assign(new Error('File quá lớn để ghép trong trình duyệt.'), { code: 'TOO_BIG' });
      const reader = r.body.getReader();
      let buf = total ? new Uint8Array(total) : null;
      const chunks = [];
      let got = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (buf && got + value.byteLength <= buf.length) buf.set(value, got);
        else {
          if (buf) {
            chunks.push(buf.subarray(0, got)); // server sent more than announced
            buf = null;
          }
          chunks.push(value);
        }
        got += value.byteLength;
        if (got > MUX_LIMIT) throw Object.assign(new Error('File quá lớn để ghép trong trình duyệt.'), { code: 'TOO_BIG' });
        onBytes(value.byteLength, total);
      }
      if (buf) return got === buf.length ? buf : buf.subarray(0, got);
      const out = new Uint8Array(got);
      let o = 0;
      for (const c of chunks) {
        out.set(c, o);
        o += c.byteLength;
      }
      return out;
    } catch (e) {
      if (signal.aborted || e.code === 'TOO_BIG') throw e;
      lastErr = e;
      await sleep(800 * 2 ** attempt);
    }
  }
  throw lastErr;
}

async function runMux({ jobId, videoUrl, audioUrl }) {
  const ctl = new AbortController();
  controllers.set(jobId, ctl);
  const t0 = performance.now();
  let got = 0;
  const totals = { v: 0, a: 0 };
  const report = throttle(() => {
    const sec = (performance.now() - t0) / 1000;
    const total = totals.v && totals.a ? totals.v + totals.a : 0;
    send({ type: 'off:progress', jobId, done: got, total, speed: sec > 1 ? `${formatBytes(got / sec)}/s` : '', stage: `Đang tải video + tiếng (${formatBytes(got)})` });
  }, 500);
  try {
    const [v, a] = await Promise.all([
      fetchBytes(videoUrl, ctl.signal, (n, total) => {
        totals.v = total;
        got += n;
        report();
      }),
      fetchBytes(audioUrl, ctl.signal, (n, total) => {
        totals.a = total;
        got += n;
        report();
      }),
    ]);
    send({ type: 'off:progress', jobId, done: 1, total: 1, stage: 'Đang ghép video + tiếng…' });
    const { parts } = muxFmp4(v, a);
    const blob = new Blob(parts, { type: 'video/mp4' });
    send({ type: 'off:done', jobId, url: blobUrl(blob, false), size: blob.size });
  } catch (e) {
    const canceled = ctl.signal.aborted;
    send({ type: 'off:error', jobId, canceled, code: e?.code || 'FETCH', error: canceled ? '' : String(e?.message || e) });
  } finally {
    controllers.delete(jobId);
  }
}

// ------------------------------------------------------------------ HLS assembly
const hlsJobs = controllers;

async function fetchPart(url, byterange, signal) {
  const headers = {};
  if (byterange) headers.Range = `bytes=${byterange.offset}-${byterange.offset + byterange.length - 1}`;
  let lastErr;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (signal.aborted) throw new DOMException('aborted', 'AbortError');
    try {
      const r = await fetch(url, { credentials: 'include', signal, headers, cache: 'no-store' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.blob();
    } catch (e) {
      if (signal.aborted) throw e;
      lastErr = e;
      await sleep(500 * 2 ** attempt);
    }
  }
  throw new Error(`Không tải được đoạn: ${lastErr?.message || 'lỗi mạng'}`);
}

async function runHls({ jobId, segments, map, mime }) {
  const ctl = new AbortController();
  hlsJobs.set(jobId, ctl);
  const parts = new Array(segments.length);
  let done = 0;
  let bytes = 0;
  const t0 = performance.now();
  const report = throttle(() => {
    const sec = (performance.now() - t0) / 1000;
    send({ type: 'off:progress', jobId, done, total: segments.length, bytes, speed: sec > 1 ? `${formatBytes(bytes / sec)}/s` : '' });
  }, 500);
  try {
    const head = map ? await fetchPart(map.url, map.byterange, ctl.signal) : null;
    await mapLimit(segments, 6, async (seg, i) => {
      try {
        parts[i] = await fetchPart(seg.url, seg.byterange, ctl.signal);
      } catch (e) {
        ctl.abort();
        throw e;
      }
      done++;
      bytes += parts[i].size;
      report();
    });
    const blob = new Blob(head ? [head, ...parts] : parts, { type: mime });
    send({ type: 'off:done', jobId, url: blobUrl(blob, false), size: blob.size });
  } catch (e) {
    const canceled = ctl.signal.aborted && e?.name === 'AbortError';
    send({ type: 'off:error', jobId, canceled, error: canceled ? '' : String(e?.message || e) });
  } finally {
    hlsJobs.delete(jobId);
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== 'offscreen') return false;
  const h = handlers[msg.type];
  if (!h) return false;
  h(msg).then(sendResponse, (e) => sendResponse({ error: String(e?.message || e) }));
  return true;
});
