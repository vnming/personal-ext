// PMT page hook. Runs in the page's MAIN world at document_start, before page scripts.
// 1) Finds HLS/DASH playlists that are loaded with odd URLs or content types.
// 2) Saves whole "blob:" (Media Source Extensions) videos without playing them: see grab().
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

  // ------------------------------------------------------------ MSE ("blob:" videos)
  // The player feeds media segments into MediaSource buffers. To save a whole video
  // without watching it, PMT clears the player's buffer (invisibly to the player), moves
  // the playhead to 0 and keeps moving it to the end of what is buffered while the video
  // stays paused. The player then downloads every segment at network speed; each segment
  // it appends is copied. lib/fmp4.js (receiver frame) puts the copies in one MP4.
  const MS = W.MediaSource;
  const SB = W.SourceBuffer;
  const ET = W.EventTarget?.prototype;
  const GRAB_LIMIT = 4 * 1024 ** 3; // per video
  const PART = 8 * 1024 * 1024; // copies are packed into Blobs of this size (the browser may page them to disk)
  const sessions = new Map();
  const sessionOf = new WeakMap(); // MediaSource -> session
  const trackOf = new WeakMap(); // SourceBuffer -> track
  let msSeq = 0;
  let drmKeySystem = '';
  const _qsa = Document.prototype.querySelectorAll;
  const origRemove = SB?.prototype.remove;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
  const viewOf = (data) => (data instanceof ArrayBuffer ? new Uint8Array(data) : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : null);
  const sameBytes = (a, b) => {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  };
  /** MP4 init chunks sometimes carry the first media fragment too: split after moov. */
  const splitInit = (u8) => {
    let p = 0;
    while (p + 8 <= u8.length) {
      const size = ((u8[p] << 24) | (u8[p + 1] << 16) | (u8[p + 2] << 8) | u8[p + 3]) >>> 0;
      const type = String.fromCharCode(u8[p + 4], u8[p + 5], u8[p + 6], u8[p + 7]);
      if (size < 8) break;
      p += size;
      if (type === 'moov') return p < u8.length ? [u8.slice(0, p), u8.slice(p)] : [u8, null];
    }
    return [u8, null];
  };

  function newSession(ms) {
    const s = { id: `ms${++msSeq}`, ms, tracks: [], blobUrl: '', drm: false, grab: null, mutedOpen: false, deferredEos: null };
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
      .filter((s) => s.tracks.length && s.ms.readyState !== 'closed')
      .map((s) => {
        const v = videoOf(s);
        return {
          id: s.id,
          src: s.blobUrl, // lets the popup find this video's preview frame
          drm: s.drm,
          grab: s.grab ? { gid: s.grab.gid, covered: s.grab.covered, duration: s.grab.duration } : null,
          tracks: s.tracks.map((t) => ({ kind: t.kind, mime: t.mime, hasInit: !!t.init, encrypted: t.encrypted })),
          video: v ? { w: v.videoWidth, h: v.videoHeight, duration: Number.isFinite(v.duration) ? v.duration : 0, live: v.duration === Infinity, time: v.currentTime, paused: v.paused } : null,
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

  // ---- hidden buffer operations: the player must not notice them
  function endHidden(t) {
    t.hidden = false;
    for (const f of t.deferred.splice(0)) {
      try {
        f();
      } catch {}
    }
    const s = t.session;
    if (s.deferredEos && !s.tracks.some((x) => x.hidden)) {
      const eos = s.deferredEos;
      s.deferredEos = null;
      try {
        eos();
      } catch {}
    }
    t.hiddenDone?.();
    t.hiddenDone = null;
  }

  /** Removes [from, to) from one SourceBuffer without the player seeing events or "updating". */
  async function hiddenRemove(t, from = 0, to = Infinity) {
    const s = t.session;
    for (let i = 0; i < 250 && realUpdating(t.sb); i++) await sleep(20);
    if (realUpdating(t.sb) || s.ms.readyState === 'closed') return false;
    try {
      if (!t.sb.buffered.length) return true;
    } catch {
      return false; // removed from its MediaSource
    }
    if (s.ms.readyState === 'ended') {
      // remove() reopens an ended MediaSource and fires "sourceopen": hide that too.
      s.mutedOpen = true;
      ET.addEventListener.call(s.ms, 'sourceopen', () => setTimeout(() => (s.mutedOpen = false), 0), { once: true });
      setTimeout(() => (s.mutedOpen = false), 2000);
    }
    const done = new Promise((res) => (t.hiddenDone = res));
    t.hidden = true;
    try {
      origRemove.call(t.sb, from, to);
    } catch {
      endHidden(t);
      return false;
    }
    await Promise.race([done, sleep(5000)]);
    if (t.hidden) endHidden(t);
    return true;
  }

  let realUpdating = () => false;
  if (SB?.prototype) {
    try {
      const d = Object.getOwnPropertyDescriptor(SB.prototype, 'updating');
      if (d?.get) {
        realUpdating = (sb) => Reflect.apply(d.get, sb, []);
        Object.defineProperty(SB.prototype, 'updating', {
          ...d,
          get: new Proxy(d.get, { apply: (target, thisArg, args) => (trackOf.get(thisArg)?.hidden ? false : Reflect.apply(target, thisArg, args)) }),
        });
      }
    } catch {}
  }

  if (MS?.prototype) {
    hook(MS.prototype, 'addSourceBuffer', (orig) => (target, thisArg, args) => {
      const sb = Reflect.apply(target, thisArg, args);
      try {
        const s = sessionOf.get(thisArg) || newSession(thisArg);
        const mime = String(args[0] || '');
        const kind = /^audio\//i.test(mime) ? 'audio' : /^video\//i.test(mime) ? 'video' : 'track';
        const t = { kind, mime, container: /webm/i.test(mime) ? 'webm' : 'mp4', sb, init: null, inits: [], gen: -1, encrypted: false, session: s, hidden: false, hiddenDone: null, deferred: [] };
        // Registered before the player gets the SourceBuffer, so these run first.
        for (const ev of ['updatestart', 'update', 'updateend', 'error', 'abort']) {
          sb.addEventListener(ev, (e) => {
            if (!t.hidden) return;
            e.stopImmediatePropagation();
            if (ev === 'updateend' || ev === 'error' || ev === 'abort') endHidden(t);
          });
        }
        s.tracks.push(t);
        trackOf.set(sb, t);
        pushStatus();
      } catch {}
      return sb;
    });
    hook(MS.prototype, 'endOfStream', (orig) => (target, thisArg, args) => {
      const s = sessionOf.get(thisArg);
      if (s?.tracks.some((t) => t.hidden)) {
        s.deferredEos = () => Reflect.apply(target, thisArg, args);
        return undefined;
      }
      return Reflect.apply(target, thisArg, args);
    });
    // "sourceopen" listeners are wrapped so the reopening caused by hiddenRemove stays unseen.
    const openWrap = new WeakMap();
    const wrapOpen = (fn) => {
      if (typeof fn !== 'function') return fn;
      let w = openWrap.get(fn);
      if (!w) {
        w = function (e) {
          if (sessionOf.get(this)?.mutedOpen) return undefined;
          return fn.call(this, e);
        };
        openWrap.set(fn, w);
      }
      return w;
    };
    try {
      if (ET) {
        MS.prototype.addEventListener = new Proxy(ET.addEventListener, {
          apply: (target, thisArg, args) => Reflect.apply(target, thisArg, args[0] === 'sourceopen' ? [args[0], wrapOpen(args[1]), ...args.slice(2)] : args),
        });
        MS.prototype.removeEventListener = new Proxy(ET.removeEventListener, {
          apply: (target, thisArg, args) => Reflect.apply(target, thisArg, args[0] === 'sourceopen' && openWrap.has(args[1]) ? [args[0], openWrap.get(args[1]), ...args.slice(2)] : args),
        });
      }
      const d = Object.getOwnPropertyDescriptor(MS.prototype, 'onsourceopen');
      if (d?.set) Object.defineProperty(MS.prototype, 'onsourceopen', { ...d, set: new Proxy(d.set, { apply: (target, thisArg, args) => Reflect.apply(target, thisArg, [wrapOpen(args[0])]) }) });
    } catch {}
  }

  if (SB?.prototype) {
    const doAppend = (target, thisArg, args, t) => {
      const r = Reflect.apply(target, thisArg, args); // throws (e.g. QuotaExceededError): nothing is copied
      if (t) {
        try {
          onAppend(t, args[0]);
        } catch {}
      }
      return r;
    };
    hook(SB.prototype, 'appendBuffer', (orig) => (target, thisArg, args) => {
      const t = trackOf.get(thisArg);
      if (t?.hidden) {
        t.deferred.push(() => doAppend(target, thisArg, args, t));
        return undefined;
      }
      return doAppend(target, thisArg, args, t);
    });
    for (const name of ['remove', 'abort', 'changeType']) {
      hook(SB.prototype, name, (orig) => (target, thisArg, args) => {
        const t = trackOf.get(thisArg);
        if (t?.hidden) {
          t.deferred.push(() => Reflect.apply(target, thisArg, args));
          return undefined;
        }
        return Reflect.apply(target, thisArg, args);
      });
    }
  }

  function onAppend(t, data) {
    const s = t.session;
    const u8v = viewOf(data);
    if (!u8v || !u8v.length) return;
    if (!t.init || isInitChunk(u8v, t.container)) {
      let [init, rest] = t.container === 'mp4' ? splitInit(u8v.slice()) : [u8v.slice(), null];
      if (hasAscii(init, ENC_BOXES)) {
        t.encrypted = true;
        s.drm = true;
      }
      // Same init again (players re-append it after a seek): same generation.
      let gen = t.inits.findIndex((x) => sameBytes(x, init));
      if (gen < 0) {
        t.inits.push(init);
        gen = t.inits.length - 1;
      }
      t.gen = gen;
      t.init = t.inits[gen];
      if (s.grab) grabGen(s.grab, t);
      if (rest && s.grab) grabChunk(s.grab, t, rest);
      pushStatus();
      return;
    }
    if (s.grab) grabChunk(s.grab, t, u8v.slice());
  }

  // ---- copies kept while a video is being saved
  function grabGen(g, t) {
    let gt = g.tracks.get(t);
    if (!gt) g.tracks.set(t, (gt = { kind: t.kind, mime: t.mime, container: t.container, gens: new Map() }));
    let ge = gt.gens.get(t.gen);
    if (!ge) gt.gens.set(t.gen, (ge = { init: t.init, parts: [], pend: [], pendBytes: 0, bytes: 0 }));
    return ge;
  }

  function grabChunk(g, t, u8) {
    if (g.closed) return;
    const ge = grabGen(g, t);
    ge.pend.push(u8);
    ge.pendBytes += u8.length;
    ge.bytes += u8.length;
    g.bytes += u8.length;
    if (ge.pendBytes >= PART) {
      ge.parts.push(new Blob(ge.pend));
      ge.pend = [];
      ge.pendBytes = 0;
    }
    if (g.bytes > GRAB_LIMIT) g.fail = 'Video quá lớn (trên 4 GB). Dùng yt-dlp (helper) cho video này.';
  }

  function grabTracks(g) {
    const out = [];
    for (const gt of g.tracks.values()) {
      const gens = [];
      for (const ge of gt.gens.values()) {
        if (!ge.bytes || !ge.init) continue;
        if (ge.pend.length) ge.parts.push(new Blob(ge.pend));
        gens.push({ init: ge.init, data: new Blob(ge.parts), bytes: ge.bytes });
      }
      if (gens.length) out.push({ kind: gt.kind, mime: gt.mime, container: gt.container, gens });
    }
    return out;
  }

  // ---- the download itself
  function bufferedAround(v, at) {
    const b = v.buffered;
    for (let i = 0; i < b.length; i++) if (b.start(i) <= at + 0.5 && b.end(i) > at) return b.end(i);
    return at;
  }

  async function grab(s, gid, title) {
    const fail = (error) => post('grab', { gid, state: 'error', error });
    if (s.grab) return fail('Video này đang được tải.');
    if (s.drm || s.tracks.some((t) => t.encrypted)) return fail('Nội dung có DRM – PMT không tải.');
    const v = videoOf(s);
    if (!v) return fail('Không tìm thấy thẻ video của luồng này trên trang.');
    for (let i = 0; i < 50 && !(v.duration > 0); i++) await sleep(100);
    const duration = v.duration;
    if (duration === Infinity) return fail('Đây là luồng trực tiếp (live): không có điểm kết thúc để tải hết. Dùng yt-dlp (helper).');
    if (!(duration > 0)) return fail('Trình phát chưa biết độ dài video. Phát vài giây rồi thử lại.');

    const g = { gid, duration, covered: 0, bytes: 0, tracks: new Map(), canceled: false, fail: '', closed: false, cov: [] };
    s.grab = g;
    const saved = { time: v.currentTime, paused: v.paused, muted: v.muted };
    const tol = Math.min(1, duration * 0.01);
    const addCoverage = () => {
      const b = v.buffered;
      for (let i = 0; i < b.length; i++) g.cov.push([b.start(i), b.end(i)]);
      g.cov.sort((x, y) => x[0] - y[0]);
      const merged = [];
      for (const r of g.cov) {
        const last = merged[merged.length - 1];
        if (last && r[0] <= last[1] + 0.05) last[1] = Math.max(last[1], r[1]);
        else merged.push([r[0], r[1]]);
      }
      g.cov = merged;
      g.covered = merged.reduce((n, [a, b2]) => n + (Math.min(b2, duration) - Math.max(a, 0)), 0);
    };
    const firstMissing = () => {
      let t = 0;
      for (const [a, b] of g.cov) {
        if (a > t + 0.05) break;
        t = Math.max(t, b);
      }
      return t;
    };
    const fmt = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

    post('grab', { gid, state: 'progress', covered: 0, duration, bytes: 0 });
    try {
      v.pause();
      for (const t of s.tracks) grabGen(g, t); // the init already in the buffer
      for (const t of s.tracks) if (!(await hiddenRemove(t))) throw new Error('Trình phát đang bận, chưa tải được. Thử lại sau vài giây.');
      v.currentTime = 0;
      let last = 0;
      let lastGrow = Date.now();
      let lastPost = 0;
      let lastNudge = 0;
      let lastStepEnd = -1;
      let lastStepAt = 0;
      let warmed = false;
      for (;;) {
        await sleep(150);
        if (g.canceled) break;
        if (g.fail) throw new Error(g.fail);
        if (!v.isConnected || s.ms.readyState === 'closed') throw new Error('Trình phát đã đóng video này.');
        if (!v.paused && warmed !== 'playing') v.pause(); // keep the video still while saving
        addCoverage();
        const now = Date.now();
        if (g.covered > last + 0.01) {
          last = g.covered;
          lastGrow = now;
        }
        if (now - lastPost > 500) {
          lastPost = now;
          post('grab', { gid, state: 'progress', covered: g.covered, duration, bytes: g.bytes });
        }
        if (g.covered >= duration - tol && firstMissing() >= duration - tol) break;
        const end = bufferedAround(v, v.currentTime);
        const ahead = end - v.currentTime;
        const idle = now - lastGrow;
        if (ahead > 1.5 && idle > 400 && now - lastStepAt > 400) {
          v.currentTime = end - 1; // the player reached its buffer goal: give it room
          lastStepEnd = end;
          lastStepAt = now;
        } else if (!warmed && v.played.length === 0 && now - lastStepAt > 1200 && idle > 1200 && Math.abs(end - lastStepEnd) < 0.05) {
          // Moving the playhead did not help: some players (video.js) load one segment at a time
          // until the video has played once. Play muted for a moment, then pause again.
          warmed = 'playing';
          v.muted = true;
          await Promise.race([v.play().catch(() => {}), sleep(1500)]);
          await sleep(300);
          v.pause();
          v.muted = saved.muted;
          warmed = true;
          lastGrow = Date.now();
        } else if (idle > 1500 && now - lastNudge > 1500 && now - lastStepAt > 1500) {
          // Nothing buffered at the playhead and nothing coming: seek again (and to the first hole).
          lastNudge = now;
          const hole = firstMissing();
          v.currentTime = Math.abs(hole - v.currentTime) > 2 && hole < duration - tol ? hole : v.currentTime;
        }
        if (idle > 45000) {
          if (g.covered >= 10) {
            g.note = `Trình phát ngừng tải ở ${fmt(firstMissing())}: file có thể thiếu đoạn cuối.`;
            break;
          }
          throw new Error('Trình phát không tải thêm dữ liệu. Thử phát video vài giây rồi bấm Tải lại.');
        }
      }
    } catch (e) {
      g.closed = true;
      s.grab = null;
      fail(String(e?.message || e));
      restore();
      return;
    }
    g.closed = true;
    s.grab = null;
    restore();
    if (g.canceled) return post('grab', { gid, state: 'canceled' });
    const tracks = grabTracks(g);
    if (!tracks.length) return fail('Không nhận được dữ liệu video nào.');
    post('grab', { gid, state: 'saving', covered: g.covered, duration, bytes: g.bytes, note: g.note || '' });
    post('grab-data', { gid, title: title || document.title, duration, note: g.note || '', tracks });
    pushStatus();

    function restore() {
      try {
        v.muted = saved.muted;
        v.currentTime = Math.min(saved.time, Math.max(0, duration - 0.1));
        if (!saved.paused) v.play().catch(() => {});
      } catch {}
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
  W.addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== W || !d || d[TAG] !== 'b2p') return;
    if (d.cmd === 'status') return post('mse', { sessions: statusList() });
    if (d.cmd === 'grab') {
      const s = sessions.get(d.msId);
      if (!s) return post('grab', { gid: d.gid, state: 'error', error: 'Không còn luồng video này (trang đã đổi video?). Mở lại PMT rồi thử lại.' });
      grab(s, String(d.gid || ''), String(d.title || '')).catch((err) => post('grab', { gid: d.gid, state: 'error', error: String(err?.message || err) }));
    } else if (d.cmd === 'grab-cancel') {
      for (const s of sessions.values()) if (s.grab && s.grab.gid === d.gid) s.grab.canceled = true;
    }
  });
})();
