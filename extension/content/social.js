// PMT social-media extractor. Finds video URLs inside the JSON that Facebook,
// Instagram, Threads, TikTok and X load for their players (GraphQL/API responses and
// inline <script type="application/json"> blocks).
//
// Classic script with no imports. It runs in two places:
//  - the page's MAIN world, listed before content/hook.js; hook.js takes the API from
//    globalThis[Symbol.for('pmt.social')] and deletes it again;
//  - Node unit tests (imported for its side effect).
(() => {
  'use strict';
  const KEY = Symbol.for('pmt.social');
  if (globalThis[KEY]) return;

  // Cheap test before any JSON.parse: does the text mention a known video field?
  const PRECHECK =
    /browser_native_|playable_url|video_versions|dash_manifest|manifest_xml|progressive_url|"hd_src|"sd_src|"variants"|playAddr|PlayAddr|bitrateInfo|"representations"/;

  const MAX_NODES = 400000;
  const MAX_DEPTH = 90;

  const isUrl = (s) => typeof s === 'string' && s.length < 6000 && /^https?:\/\//i.test(s);
  const num = (v) => {
    const n = typeof v === 'string' ? parseFloat(v) : v;
    return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0;
  };
  const text = (v) => (typeof v === 'string' ? v : v && typeof v.text === 'string' ? v.text : '');
  const firstUrl = (...vals) => vals.find(isUrl) || '';

  /** Parses a response body: plain JSON, JSON with an anti-hijack prefix, or one JSON value per line. */
  function parseText(body) {
    const t = String(body || '').replace(/^\s*(?:for\s*\(\s*;\s*;\s*\)\s*;|while\s*\(\s*1\s*\)\s*;|\)\]\}'[^\n]*\n?)/, '');
    try {
      return [JSON.parse(t)];
    } catch {}
    const out = [];
    for (const line of t.split(/\r?\n/)) {
      const l = line.trim();
      if (l.length < 2 || (l[0] !== '{' && l[0] !== '[')) continue;
      try {
        out.push(JSON.parse(l));
      } catch {}
    }
    return out;
  }

  // ------------------------------------------------------------ metadata of one node
  function idOf(o) {
    for (const k of ['video_id', 'videoId', 'pk', 'id_str', 'id']) {
      const v = o[k];
      if (typeof v === 'string' && v && v.length < 100) return v;
      if (typeof v === 'number' && v > 0) return String(v);
    }
    return '';
  }

  function ownerOf(o) {
    for (const k of ['owner', 'user', 'author', 'story_bucket_owner', 'video_owner', 'actor', 'creator']) {
      const u = o[k];
      if (!u || typeof u !== 'object') continue;
      const n = u.username || u.uniqueId || u.screen_name || u.name || u.nickname || u.full_name;
      if (typeof n === 'string' && n) return n;
    }
    if (Array.isArray(o.actors) && typeof o.actors[0]?.name === 'string') return o.actors[0].name;
    // X: tweet result -> core.user_results.result.{core|legacy}.screen_name
    const xu = o.core?.user_results?.result;
    const sn = xu?.core?.screen_name || xu?.legacy?.screen_name;
    return typeof sn === 'string' ? sn : '';
  }

  function titleOf(o) {
    return (
      text(o.title) ||
      text(o.message) ||
      text(o.caption) ||
      (typeof o.desc === 'string' ? o.desc : '') ||
      (typeof o.full_text === 'string' ? o.full_text : '') ||
      text(o.savable_description) ||
      ''
    ).trim();
  }

  function thumbOf(o) {
    return firstUrl(
      o.preferred_thumbnail?.image?.uri,
      o.thumbnailImage?.uri,
      o.thumbnail_image?.uri,
      o.image_versions2?.candidates?.[0]?.url,
      o.cover,
      o.originCover,
      o.media_url_https,
      o.thumbnail_url,
      o.thumbnailUrl,
      o.poster,
    );
  }

  function durationOf(o) {
    return (
      num(o.playable_duration_in_ms) / 1000 ||
      num(o.duration_millis) / 1000 ||
      num(o.video_duration) ||
      num(o.length_in_second) ||
      num(o.playable_duration) ||
      (typeof o.duration === 'number' ? num(o.duration) : 0)
    );
  }

  function localMeta(o) {
    const m = {};
    const id = idOf(o);
    if (id) m.id = id;
    const title = titleOf(o);
    if (title) m.title = title.slice(0, 300);
    const owner = ownerOf(o);
    if (owner) m.owner = owner.slice(0, 100);
    const thumb = thumbOf(o);
    if (thumb) m.thumb = thumb;
    const d = durationOf(o);
    if (d) m.duration = d;
    const w = num(o.original_width) || num(o.width) || num(o.original_info?.width);
    const h = num(o.original_height) || num(o.height) || num(o.original_info?.height);
    if (w && h) {
      m.w = w;
      m.h = h;
    }
    return m;
  }

  // ------------------------------------------------------------ video fields of one node
  const MUXED_KEYS = [
    ['browser_native_hd_url', 'hd'],
    ['playable_url_quality_hd', 'hd'],
    ['hd_src_no_ratelimit', 'hd'],
    ['hd_src', 'hd'],
    ['browser_native_sd_url', 'sd'],
    ['playable_url', 'sd'],
    ['sd_src_no_ratelimit', 'sd'],
    ['sd_src', 'sd'],
  ];
  const MANIFEST_KEYS = ['dash_manifest', 'video_dash_manifest', 'manifest_xml', 'dash_manifest_xml_string', 'dash_manifest_xml'];

  function wh(url) {
    const m = String(url).match(/\/(\d{2,4})x(\d{2,4})\//);
    return m ? { w: +m[1], h: +m[2] } : { w: 0, h: 0 };
  }

  function fields(o) {
    const f = { muxed: [], video: [], audio: [], manifests: [] };
    for (const [k, q] of MUXED_KEYS) if (isUrl(o[k])) f.muxed.push({ url: o[k], q });

    if (Array.isArray(o.progressive_urls)) {
      for (const p of o.progressive_urls) {
        if (isUrl(p?.progressive_url)) f.muxed.push({ url: p.progressive_url, q: String(p.metadata?.quality || '').toLowerCase() });
      }
    }
    // Instagram / Threads
    if (Array.isArray(o.video_versions)) {
      for (const v of o.video_versions) if (isUrl(v?.url)) f.muxed.push({ url: v.url, w: num(v.width), h: num(v.height) });
    }
    // X / Twitter
    if (Array.isArray(o.variants)) {
      for (const v of o.variants) {
        if (!isUrl(v?.url)) continue;
        const ct = String(v.content_type || v.contentType || '');
        if (/mpegurl/i.test(ct) || /\.m3u8(\?|$)/i.test(v.url)) f.manifests.push({ type: 'hls', url: v.url });
        else if (/video\/mp4/i.test(ct) || /\.mp4(\?|$)/i.test(v.url)) f.muxed.push({ url: v.url, ...wh(v.url), bw: num(v.bitrate) });
      }
    }
    // TikTok (downloadAddr is watermarked: skipped)
    if (isUrl(o.playAddr)) f.muxed.push({ url: o.playAddr, w: num(o.width), h: num(o.height), q: 'play' });
    if (Array.isArray(o.bitrateInfo)) {
      for (const b of o.bitrateInfo) {
        const pa = b?.PlayAddr || b?.playAddr;
        const list = pa?.UrlList || pa?.urlList;
        const url = Array.isArray(list) ? list.find(isUrl) : '';
        if (url) {
          f.muxed.push({
            url,
            w: num(pa.Width || pa.width),
            h: num(pa.Height || pa.height),
            bw: num(b.Bitrate || b.bitrate),
            codecs: String(b.CodecType || b.codecType || ''),
            size: num(pa.DataSize || pa.dataSize),
          });
        }
      }
    }
    // DASH manifests (Facebook, Instagram, Threads)
    for (const k of MANIFEST_KEYS) {
      const v = o[k];
      if (typeof v === 'string' && v.length < 3e6 && /<(?:\w+:)?MPD[\s>]/i.test(v.slice(0, 4000))) f.manifests.push({ type: 'dash', xml: v });
    }
    if (isUrl(o.dash_manifest_url)) f.manifests.push({ type: 'dash', url: o.dash_manifest_url });
    if (isUrl(o.manifest_url) && /\.mpd(\?|$)/i.test(o.manifest_url)) f.manifests.push({ type: 'dash', url: o.manifest_url });
    // Facebook "representations": one entry per DASH track
    if (Array.isArray(o.representations)) {
      for (const r of o.representations) {
        const url = r?.base_url || r?.baseUrl || r?.url;
        if (!isUrl(url)) continue;
        const mime = String(r.mime_type || r.mimeType || '');
        const t = { url, w: num(r.width), h: num(r.height), bw: num(r.bandwidth), codecs: String(r.codecs || ''), mime };
        if (/^audio\//i.test(mime)) f.audio.push(t);
        else if (/^video\//i.test(mime) || t.h) f.video.push(t);
      }
    }
    return f.muxed.length || f.video.length || f.audio.length || f.manifests.length ? f : null;
  }

  // ------------------------------------------------------------ tree walk
  /**
   * Walks parsed JSON and returns one record per video:
   * {id, title, owner, thumb, duration, w, h, muxed[], video[], audio[], manifests[]}.
   * Metadata a node lacks is taken from its nearest ancestor that has it.
   */
  function extract(roots) {
    const records = new Map();
    let nodes = 0;

    function add(f, meta) {
      const key = meta.id || f.muxed[0]?.url || f.video[0]?.url || f.manifests[0]?.url || `m${records.size}`;
      let r = records.get(key);
      if (!r) {
        r = { id: meta.id || '', title: '', owner: '', thumb: '', duration: 0, w: 0, h: 0, muxed: [], video: [], audio: [], manifests: [] };
        records.set(key, r);
      }
      for (const k of ['title', 'owner', 'thumb', 'duration', 'w', 'h']) if (!r[k] && meta[k]) r[k] = meta[k];
      for (const k of ['muxed', 'video', 'audio']) {
        for (const x of f[k]) if (!r[k].some((y) => y.url === x.url)) r[k].push(x);
      }
      for (const m of f.manifests) {
        if (!r.manifests.some((y) => (m.url ? y.url === m.url : y.xml === m.xml))) r.manifests.push(m);
      }
    }

    function visit(node, ctx, depth) {
      if (!node || typeof node !== 'object' || depth > MAX_DEPTH || ++nodes > MAX_NODES) return;
      if (Array.isArray(node)) {
        for (const x of node) visit(x, ctx, depth + 1);
        return;
      }
      const local = localMeta(node);
      let here = ctx;
      for (const k in local) {
        here = { ...ctx, ...local };
        break;
      }
      const f = fields(node);
      if (f) {
        // TikTok playAddr has no size of its own: use the video node's.
        for (const m of f.muxed) {
          if (!m.w && here.w && m.q === 'play') {
            m.w = here.w;
            m.h = here.h;
          }
        }
        add(f, here);
      }
      for (const k in node) {
        const v = node[k];
        if (v && typeof v === 'object') visit(v, here, depth + 1);
      }
    }

    for (const r of roots) visit(r, {}, 0);
    return [...records.values()];
  }

  function fromText(body) {
    const s = String(body || '');
    if (!PRECHECK.test(s)) return [];
    return extract(parseText(s));
  }

  /** Platform short name for a host name, or '' when it is not a supported site. */
  function platformOf(host) {
    const h = String(host || '').toLowerCase();
    if (/(?:^|\.)(?:facebook\.com|messenger\.com|fb\.watch)$/.test(h)) return 'fb';
    if (/(?:^|\.)instagram\.com$/.test(h)) return 'ig';
    if (/(?:^|\.)threads\.(?:net|com)$/.test(h)) return 'th';
    if (/(?:^|\.)tiktok\.com$/.test(h)) return 'tt';
    if (/(?:^|\.)(?:x|twitter)\.com$/.test(h)) return 'x';
    return '';
  }

  Object.defineProperty(globalThis, KEY, {
    value: Object.freeze({ PRECHECK, parseText, extract, fromText, platformOf, precheck: (s) => PRECHECK.test(String(s || '')) }),
    configurable: true,
  });
})();
