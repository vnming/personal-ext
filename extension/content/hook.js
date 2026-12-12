// PMT page hook. Runs in the page's MAIN world at document_start, before page scripts.
// 1) Finds HLS/DASH playlists that are loaded with odd URLs or content types.
// 2) Records Media Source Extensions (MSE) data so "blob:" videos can be saved.
// 3) Detects DRM (EME) so protected content is never captured.
// 4) On Facebook, Instagram, Threads, TikTok and X: reads the JSON the site loads for
//    its players (API responses, inline JSON scripts) and reports the video URLs in it,
//    using the extractor from content/social.js.
// Talks to content/bridge.js with window.postMessage. Hooks use Proxy so wrapped
// functions still look native to page scripts.
(() => {
  'use strict';
  const W = window;
  const FLAG = Symbol.for('pmt.hook');
  if (W[FLAG]) return;
  try {
    Object.defineProperty(W, FLAG, { value: true });
  } catch {
    return;
  }

  const TAG = '__pmt__';
  const _post = W.postMessage.bind(W);
  const post = (type, data) => {
    try {
      _post({ [TAG]: 'p2b', type, data }, '*');
    } catch {}
  };
  const hook = (obj, name, make) => {
    try {
      const orig = obj?.[name];
      if (typeof orig !== 'function') return;
      obj[name] = new Proxy(orig, { apply: make(orig) });
    } catch {}
  };

  // ------------------------------------------------------------ social media JSON
  const SOC_KEY = Symbol.for('pmt.social');
  const SOC = W[SOC_KEY];
  try {
    delete W[SOC_KEY];
  } catch {}
  const platform = SOC ? SOC.platformOf(location.hostname) : '';
  const SOC_CT = /json|javascript|text\/(?:html|plain)|^$/i;
  const SOC_MAX = 30 * 1024 * 1024;
  const sentSoc = new Set();
  const socialSend = (records) => {
    const out = [];
    for (const r of records) {
      const k = [r.id, r.muxed.length, r.video.length, r.audio.length, r.manifests.length, r.muxed[0]?.url || r.video[0]?.url || r.manifests[0]?.url || ''].join('|');
      if (sentSoc.has(k)) continue;
      sentSoc.add(k);
      out.push(r);
    }
    if (sentSoc.size > 5000) sentSoc.clear();
    for (let i = 0; i < out.length; i += 40) post('social', { platform, records: out.slice(i, i + 40) });
  };
  const socialText = (txt) => {
    try {
      if (txt && txt.length < SOC_MAX && SOC.precheck(txt)) socialSend(SOC.fromText(txt));
    } catch {}
  };
  // Reads a cloned body up to SOC_MAX and for at most 60 s, so a never-ending
  // (streaming) response cannot keep growing in memory.
  const readCapped = async (res) => {
    const reader = res.body?.getReader();
    if (!reader) return '';
    const dec = new TextDecoder();
    let out = '';
    const timer = setTimeout(() => reader.cancel().catch(() => {}), 60000);
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        out += dec.decode(value, { stream: true });
        if (out.length > SOC_MAX) {
          reader.cancel().catch(() => {});
          return '';
        }
      }
      return out + dec.decode();
    } finally {
      clearTimeout(timer);
    }
  };
  const socialObj = (obj) => {
    try {
      socialSend(SOC.extract([obj]));
    } catch {}
  };

  // ------------------------------------------------------------ playlist sniffing
  const STREAM_URL = /\.(m3u8|mpd)(?:[?#]|$)/i;
  const AMBIGUOUS = /^(|text\/plain|application\/octet-stream|binary\/octet-stream|application\/x-unknown)$/i;
  const seen = new Set();
  const sniff = (text) => {
    const h = String(text || '').slice(0, 2048).trimStart();
    if (h.startsWith('#EXTM3U')) return 'hls';
    if (/<MPD[\s>]/i.test(h)) return 'dash';
    return null;
  };
  const report = (url, kind) => {
    if (!url || seen.has(url) || !/^https?:/i.test(url)) return;
    seen.add(url);
    post('url', { url, kind });
  };
  const absUrl = (u) => {
    try {
      return new URL(u, location.href).href;
    } catch {
      return '';
    }
  };

  hook(W, 'fetch', (orig) => (target, thisArg, args) => {
    const p = Reflect.apply(target, thisArg, args);
    try {
      p.then((res) => {
        try {
          const url = res.url || absUrl(args[0]?.url || args[0]);
          const ct = (res.headers.get('content-type') || '').split(';')[0].trim();
          const len = +res.headers.get('content-length') || 0;
          if (platform && SOC_CT.test(ct) && res.type !== 'opaque' && (!len || len < SOC_MAX)) {
            readCapped(res.clone())
              .then((t) => setTimeout(() => socialText(t), 0))
              .catch(() => {});
          }
          if (!url || seen.has(url)) return;
          if (STREAM_URL.test(url)) return report(url, /\.mpd/i.test(url) ? 'dash' : 'hls');
          if (/mpegurl/i.test(ct)) return report(url, 'hls');
          if (/dash\+xml/i.test(ct)) return report(url, 'dash');
          if (AMBIGUOUS.test(ct) && res.type !== 'opaque' && (!len || len < 512 * 1024)) {
            res
              .clone()
              .text()
              .then((t) => {
                const k = sniff(t);
                if (k) report(url, k);
              })
              .catch(() => {});
          }
        } catch {}
      }).catch(() => {});
    } catch {}
    return p;
  });

  const XHR = W.XMLHttpRequest?.prototype;
  const xhrUrl = new WeakMap();
  hook(XHR, 'open', (orig) => (target, thisArg, args) => {
    try {
      xhrUrl.set(thisArg, absUrl(args[1]));
      thisArg.addEventListener('load', function () {
        try {
          const url = this.responseURL || xhrUrl.get(this);
          const ct = (this.getResponseHeader('content-type') || '').split(';')[0].trim();
          if (platform && SOC_CT.test(ct)) {
            if (this.responseType === '' || this.responseType === 'text') {
              const t = this.responseText;
              setTimeout(() => socialText(t), 0);
            } else if (this.responseType === 'json' && this.response && typeof this.response === 'object') {
              const o = this.response;
              setTimeout(() => socialObj(o), 0);
            }
          }
          if (!url || seen.has(url)) return;
          if (STREAM_URL.test(url)) return report(url, /\.mpd/i.test(url) ? 'dash' : 'hls');
          if (/mpegurl/i.test(ct)) return report(url, 'hls');
          if (/dash\+xml/i.test(ct)) return report(url, 'dash');
          if ((this.responseType === '' || this.responseType === 'text') && AMBIGUOUS.test(ct)) {
            const k = sniff(this.responseText);
            if (k) report(url, k);
          }
        } catch {}
      });
    } catch {}
    return Reflect.apply(target, thisArg, args);
  });

  // ------------------------------------------------------------ MSE recording
  const MS = W.MediaSource;
  const SB = W.SourceBuffer;
  const LIMIT_BYTES = 2 * 1024 ** 3; // stop recording above 2 GB per session
  const sessions = new Map();
  const sessionOf = new WeakMap(); // MediaSource -> session
  const trackOf = new WeakMap(); // SourceBuffer -> track
  let msSeq = 0;
  let drmKeySystem = '';
  const _qsa = Document.prototype.querySelectorAll;

  const isInitChunk = (u8, container) => {
    if (container === 'webm') return u8[0] === 0x1a && u8[1] === 0x45 && u8[2] === 0xdf && u8[3] === 0xa3;
    if (u8.length < 8) return false;
    const t = String.fromCharCode(u8[4], u8[5], u8[6], u8[7]);
    return t === 'ftyp' || t === 'moov';
  };
  const hasAscii = (u8, words) => {
    const n = Math.min(u8.length, 256 * 1024);
    for (let i = 0; i < n - 4; i++) {
      for (const w of words) {
        if (u8[i] === w[0] && u8[i + 1] === w[1] && u8[i + 2] === w[2] && u8[i + 3] === w[3]) return true;
      }
    }
    return false;
  };
  const ENC_BOXES = ['encv', 'enca', 'tenc', 'pssh'].map((w) => [...w].map((c) => c.charCodeAt(0)));
  const copyBytes = (data) => {
    if (data instanceof ArrayBuffer) return new Uint8Array(data.slice(0));
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
    return null;
  };

  function newSession(ms) {
    const s = { id: `ms${++msSeq}`, ms, tracks: [], recording: false, total: 0, blobUrl: '', drm: false, warn: '' };
    sessions.set(s.id, s);
    sessionOf.set(ms, s);
    return s;
  }

  function videoOf(s) {
    const vids = [..._qsa.call(document, 'video')];
    return (
      vids.find((v) => s.blobUrl && (v.src === s.blobUrl || v.currentSrc === s.blobUrl)) ||
      (sessions.size === 1 ? vids.sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0] : null) ||
      null
    );
  }

  function statusList() {
    return [...sessions.values()]
      .filter((s) => s.tracks.length)
      .map((s) => {
        const v = videoOf(s);
        return {
          id: s.id,
          recording: s.recording,
          total: s.total,
          drm: s.drm,
          warn: s.warn,
          tracks: s.tracks.map((t) => ({ kind: t.kind, mime: t.mime, bytes: t.bytes, inits: t.inits, hasInit: !!t.init, encrypted: t.encrypted })),
          video: v ? { w: v.videoWidth, h: v.videoHeight, duration: Number.isFinite(v.duration) ? v.duration : 0, time: v.currentTime, paused: v.paused, rate: v.playbackRate } : null,
        };
      });
  }

  let statusTimer = null;
  const pushStatus = () => {
    if (statusTimer) return;
    statusTimer = setTimeout(() => {
      statusTimer = null;
      post('mse', { sessions: statusList() });
    }, 800);
  };
  setInterval(() => {
    for (const s of sessions.values()) if (s.recording) return pushStatus();
  }, 1500);

  if (MS?.prototype) {
    hook(MS.prototype, 'addSourceBuffer', (orig) => (target, thisArg, args) => {
      const sb = Reflect.apply(target, thisArg, args);
      try {
        const s = sessionOf.get(thisArg) || newSession(thisArg);
        const mime = String(args[0] || '');
        const kind = /^audio\//i.test(mime) ? 'audio' : /^video\//i.test(mime) ? 'video' : 'track';
        const t = { kind, mime, container: /webm/i.test(mime) ? 'webm' : 'mp4', init: null, chunks: [], bytes: 0, inits: 0, encrypted: false, session: s };
        s.tracks.push(t);
        trackOf.set(sb, t);
        pushStatus();
      } catch {}
      return sb;
    });
  }

  if (SB?.prototype) {
    hook(SB.prototype, 'appendBuffer', (orig) => (target, thisArg, args) => {
      try {
        const t = trackOf.get(thisArg);
        if (t) onAppend(t, args[0]);
      } catch {}
      return Reflect.apply(target, thisArg, args);
    });
  }

  function onAppend(t, data) {
    const s = t.session;
    if (!t.init) {
      const u8 = copyBytes(data);
      if (!u8) return;
      t.init = u8;
      t.inits = 1;
      if (hasAscii(u8, ENC_BOXES)) {
        t.encrypted = true;
        s.drm = true;
      }
      pushStatus();
      return;
    }
    if (!s.recording) return;
    const u8 = copyBytes(data);
    if (!u8) return;
    if (isInitChunk(u8, t.container)) {
      t.inits++;
      if (hasAscii(u8, ENC_BOXES)) {
        t.encrypted = true;
        s.drm = true;
      }
      s.warn = 'Chất lượng thay đổi trong lúc ghi; nên khoá chất lượng trong trình phát.';
    }
    t.chunks.push(u8);
    t.bytes += u8.byteLength;
    s.total += u8.byteLength;
    if (s.total > LIMIT_BYTES) {
      s.recording = false;
      s.warn = 'Đã dừng ghi: vượt 2 GB.';
    }
  }

  hook(URL, 'createObjectURL', (orig) => (target, thisArg, args) => {
    const url = Reflect.apply(target, thisArg, args);
    try {
      const obj = args[0];
      if (MS && obj instanceof MS) {
        const s = sessionOf.get(obj) || newSession(obj);
        s.blobUrl = url;
      } else if (obj instanceof Blob && obj.size > 0 && obj.size < 2 * 1024 * 1024 && /mpegurl|dash|xml|text|^$/i.test(obj.type)) {
        obj
          .text()
          .then((txt) => {
            const k = sniff(txt);
            if (k) post('playlist', { text: txt, kind: k, base: location.href });
          })
          .catch(() => {});
      }
    } catch {}
    return url;
  });

  // ------------------------------------------------------------ social media: inline JSON
  if (platform) {
    const seenScripts = new WeakSet();
    const SCRIPT_SEL = 'script[type="application/json"],script#__UNIVERSAL_DATA_FOR_REHYDRATION__,script#SIGI_STATE,script#__NEXT_DATA__';
    const scan = () => {
      if (document.readyState === 'loading') return; // inline scripts may still be streaming in
      try {
        for (const s of _qsa.call(document, SCRIPT_SEL)) {
          if (seenScripts.has(s)) continue;
          seenScripts.add(s);
          socialText(s.textContent || '');
        }
      } catch {}
    };
    let scanTimer = 0;
    const later = (ms = 400) => {
      clearTimeout(scanTimer);
      scanTimer = setTimeout(scan, ms);
    };
    const mo = new MutationObserver((muts) => {
      for (const m of muts) for (const n of m.addedNodes) if (n.nodeName === 'SCRIPT') return later();
    });
    try {
      mo.observe(document, { childList: true, subtree: true });
    } catch {}
    document.addEventListener('DOMContentLoaded', () => later(0));
    W.addEventListener('load', () => {
      later(0);
      setTimeout(() => mo.disconnect(), 30000); // later data comes from API responses
    });
  }

  // ------------------------------------------------------------ DRM detection
  const nav = W.Navigator?.prototype;
  hook(nav, 'requestMediaKeySystemAccess', (orig) => (target, thisArg, args) => {
    const p = Reflect.apply(target, thisArg, args);
    try {
      p.then((access) => {
        drmKeySystem = access?.keySystem || String(args[0] || '');
      }).catch(() => {});
    } catch {}
    return p;
  });
  hook(W.HTMLMediaElement?.prototype, 'setMediaKeys', (orig) => (target, thisArg, args) => {
    try {
      if (args[0]) {
        for (const s of sessions.values()) if (!s.blobUrl || thisArg.src === s.blobUrl) s.drm = true;
        post('drm', { keySystem: drmKeySystem || 'EME' });
        pushStatus();
      }
    } catch {}
    return Reflect.apply(target, thisArg, args);
  });

  // ------------------------------------------------------------ commands from the bridge
  function save(s, title) {
    if (s.drm || s.tracks.some((t) => t.encrypted)) {
      post('mse-error', { id: s.id, error: 'Nội dung có DRM – PMT không lưu.' });
      return;
    }
    const sid = Math.random().toString(36).slice(2, 10);
    const files = [];
    s.tracks.forEach((t, i) => {
      if (!t.init || !t.chunks.length) return;
      const ext = t.container === 'webm' ? (t.kind === 'audio' ? 'weba' : 'webm') : t.kind === 'audio' ? 'm4a' : 'mp4';
      const name = `pmt-mse-${sid}-${t.kind}${i}.${ext}`;
      const blob = new Blob([t.init, ...t.chunks], { type: t.mime.split(';')[0] || 'application/octet-stream' });
      files.push({ name, kind: t.kind, mime: t.mime, blob, size: blob.size });
      t.chunks = [];
      t.bytes = 0;
    });
    s.recording = false;
    s.total = 0;
    if (!files.length) {
      post('mse-error', { id: s.id, error: 'Chưa ghi được dữ liệu. Bấm "Bắt đầu ghi" rồi phát video.' });
      return;
    }
    post('mse-blobs', { sid, title: title || document.title, files });
    pushStatus();
  }

  W.addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== W || !d || d[TAG] !== 'b2p') return;
    if (d.cmd === 'status') return post('mse', { sessions: statusList() });
    const s = sessions.get(d.msId);
    if (!s) return;
    const v = videoOf(s);
    switch (d.cmd) {
      case 'start':
        if (s.drm) return post('mse-error', { id: s.id, error: 'Nội dung có DRM – PMT không ghi.' });
        for (const t of s.tracks) {
          t.chunks = [];
          t.bytes = 0;
        }
        s.total = 0;
        s.warn = '';
        s.recording = true;
        break;
      case 'restart':
        if (s.drm) return post('mse-error', { id: s.id, error: 'Nội dung có DRM – PMT không ghi.' });
        for (const t of s.tracks) {
          t.chunks = [];
          t.bytes = 0;
        }
        s.total = 0;
        s.warn = '';
        s.recording = true;
        if (v) {
          v.currentTime = 0;
          v.play().catch(() => {});
        }
        break;
      case 'stop':
        s.recording = false;
        break;
      case 'discard':
        s.recording = false;
        for (const t of s.tracks) {
          t.chunks = [];
          t.bytes = 0;
        }
        s.total = 0;
        break;
      case 'save':
        save(s, d.title);
        break;
      case 'rate':
        if (v && d.rate > 0) v.playbackRate = d.rate;
        break;
    }
    pushStatus();
  });
})();
