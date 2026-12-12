// Social-media videos (Facebook, Instagram, Threads, TikTok, X) as one "social" item
// per video, built from two sources that are merged by shared keys:
//  - JSON records found by the page hook (all qualities, title, owner, thumbnail);
//  - CDN track requests seen by the sniffer (what the player really loads).
// Keys: vid:<platform>:<id>, asset:<efg asset id>, path:<URL path of a track>.
import { parseMetaCdn, platformOf } from '../lib/meta.js';
import { parseMPDSummary } from '../lib/dash.js';
import { hashId } from '../lib/util.js';
import { fetchText } from './net.js';

const CAP = { video: 12, audio: 4, muxed: 10, hls: 4 };
const MAX_SOCIAL = 80;

const pathOf = (url) => {
  try {
    return new URL(url).pathname;
  } catch {
    return '';
  }
};

function index(t) {
  if (!t.socIndex) {
    t.socIndex = new Map();
    for (const it of t.items.values()) if (it.kind === 'social') for (const k of it.keys || []) t.socIndex.set(k, it.id);
  }
  return t.socIndex;
}

function findItems(t, keys) {
  const idx = index(t);
  const found = [];
  for (const k of keys) {
    const it = t.items.get(idx.get(k));
    if (it && it.kind === 'social' && !found.includes(it)) found.push(it);
  }
  return found;
}

function addKeys(t, it, keys) {
  const idx = index(t);
  for (const k of keys) {
    if (!it.keys.includes(k)) it.keys.push(k);
    idx.set(k, it.id);
  }
}

function newItem(platform, firstKey) {
  return {
    id: `soc:${hashId(firstKey)}`,
    kind: 'social',
    platform,
    title: '',
    owner: '',
    thumb: '',
    duration: 0,
    w: 0,
    h: 0,
    keys: [],
    video: [],
    audio: [],
    muxed: [],
    hls: [],
    referer: '',
    ts: Date.now(),
    seen: 0,
    active: 0,
  };
}

function mergeRep(list, rep, cap) {
  const p = pathOf(rep.url);
  const cur = list.find((x) => pathOf(x.url) === p);
  if (cur) {
    for (const [k, v] of Object.entries(rep)) if (v && !cur[k]) cur[k] = v;
    if (rep.size > (cur.size || 0)) cur.size = rep.size;
    if (rep.src === 'json') {
      cur.url = rep.url; // signed URL from JSON is the complete one
      if (rep.w && rep.h) {
        cur.w = rep.w; // real frame size beats the label in the URL
        cur.h = rep.h;
      }
    }
    return;
  }
  if (list.length < cap) list.push(rep);
}

/** "p" of a track: the short side of the frame (1080 for 1080x1920), else the URL label. */
export const pOf = (r) => (r.w && r.h ? Math.min(r.w, r.h) : r.h || r.p || 0);

function sortReps(it) {
  // Progressive files are often labelled with their width only (…C3.720.… = 720 wide):
  // take the frame shape from a DASH track or from the video's own size.
  const shape = it.video.find((x) => x.w && x.h) || (it.w && it.h ? it : null);
  for (const m of it.muxed) {
    if (m.w || m.h || !m.lw) continue;
    const same = it.video.find((x) => x.w === m.lw && x.h);
    if (same) {
      m.w = same.w;
      m.h = same.h;
    } else if (shape) {
      m.w = m.lw;
      m.h = Math.round((m.lw * shape.h) / shape.w / 2) * 2;
    } else if (!m.p) {
      m.p = m.lw;
    }
  }
  it.video.sort((a, b) => pOf(b) - pOf(a) || (b.bw || 0) - (a.bw || 0));
  it.audio.sort((a, b) => (b.bw || 0) - (a.bw || 0));
  it.muxed.sort((a, b) => pOf(b) - pOf(a) || (b.bw || 0) - (a.bw || 0));
}

function mergeItems(t, dst, src) {
  for (const k of ['title', 'owner', 'thumb', 'duration', 'w', 'h', 'referer']) if (!dst[k] && src[k]) dst[k] = src[k];
  for (const k of ['video', 'audio', 'muxed']) for (const r of src[k]) mergeRep(dst[k], r, CAP[k]);
  for (const u of src.hls) if (!dst.hls.includes(u) && dst.hls.length < CAP.hls) dst.hls.push(u);
  dst.seen = Math.max(dst.seen, src.seen);
  dst.active = Math.max(dst.active, src.active);
  dst.ts = Math.min(dst.ts, src.ts);
  t.items.delete(src.id);
  addKeys(t, dst, src.keys);
}

/** Finds or creates the item for these keys, merging items the keys link together. */
function itemFor(t, keys, platform) {
  const found = findItems(t, keys);
  let it = found[0];
  if (!it) {
    it = newItem(platform, keys[0]);
    t.items.set(it.id, it);
    trim(t);
  }
  for (const other of found.slice(1)) mergeItems(t, it, other);
  addKeys(t, it, keys);
  if (!it.platform && platform) it.platform = platform;
  return it;
}

function trim(t) {
  const list = [...t.items.values()].filter((i) => i.kind === 'social');
  if (list.length <= MAX_SOCIAL) return;
  list.sort((a, b) => (a.active || a.seen || a.ts) - (b.active || b.seen || b.ts));
  for (const it of list.slice(0, list.length - MAX_SOCIAL)) t.items.delete(it.id);
}

/** Plain video/audio items that are tracks of a social item are hidden. */
function hideDuplicates(t, it) {
  const paths = new Set(it.keys.filter((k) => k.startsWith('path:')).map((k) => k.slice(5)));
  for (const other of t.items.values()) {
    if (other.kind === 'social' || other.hidden || other.kind === 'image') continue;
    if (paths.has(pathOf(other.url))) other.hidden = true;
  }
}

export function isSocialTrackPath(t, url) {
  return index(t).has(`path:${pathOf(url)}`);
}

function repFromUrl(url, extra, src) {
  const info = parseMetaCdn(url);
  return {
    rep: { url, ...extra, codec: extra.codec || info?.codec || '', p: info?.height || 0, lw: info?.width || 0, tag: info?.tag || '', src },
    info,
  };
}

/**
 * Adds one JSON record from the page hook.
 * @returns {Promise<object|null>} the item, or null when the record had nothing usable
 */
export async function ingestRecord(t, rec, platform, referer) {
  const lists = { video: [], audio: [], muxed: [], hls: [] };
  const keys = [];
  const addUrlKeys = (info, url) => {
    if (info?.asset) keys.push(`asset:${info.asset}`);
    const p = pathOf(url);
    if (p && p.length > 12) keys.push(`path:${p}`);
  };
  const push = (kind, url, extra) => {
    if (!/^https?:\/\//i.test(url || '')) return;
    const { rep, info } = repFromUrl(url, extra, 'json');
    // A "muxed" URL whose efg says it is a DASH track is filed as that track.
    const k = kind === 'muxed' && (info?.track === 'video' || info?.track === 'audio') ? info.track : kind;
    lists[k].push(rep);
    addUrlKeys(info, url);
  };

  for (const m of rec.muxed || []) push('muxed', m.url, { w: m.w || 0, h: m.h || 0, q: m.q || '', bw: m.bw || 0, size: m.size || 0, codecs: m.codecs || '' });
  for (const v of rec.video || []) push('video', v.url, { w: v.w || 0, h: v.h || 0, bw: v.bw || 0, codecs: v.codecs || '' });
  for (const a of rec.audio || []) push('audio', a.url, { bw: a.bw || 0, codecs: a.codecs || '' });
  for (const man of rec.manifests || []) {
    if (man.type === 'hls' && man.url) {
      lists.hls.push(man.url);
      keys.push(`path:${pathOf(man.url)}`);
      continue;
    }
    let xml = man.xml;
    if (!xml && man.url) xml = await fetchText(man.url, { referer }).catch(() => '');
    if (!xml) continue;
    let mpd;
    try {
      mpd = parseMPDSummary(xml, man.url || '');
    } catch {
      continue;
    }
    if (mpd.drm) continue; // protected: never offered
    for (const v of mpd.video) if (v.url) push('video', v.url, { w: v.width, h: v.height, bw: v.bandwidth, codecs: v.codecs, q: v.quality });
    for (const a of mpd.audio) if (a.url) push('audio', a.url, { bw: a.bandwidth, codecs: a.codecs });
    if (!rec.duration && mpd.duration) rec.duration = mpd.duration;
  }
  if (!lists.video.length && !lists.audio.length && !lists.muxed.length && !lists.hls.length) return null;
  if (rec.id) keys.unshift(`vid:${platform}:${rec.id}`);
  if (!keys.length) return null;

  const it = itemFor(t, [...new Set(keys)], platform);
  for (const k of ['title', 'owner', 'thumb', 'duration', 'w', 'h']) if (!it[k] && rec[k]) it[k] = rec[k];
  if (!it.referer) it.referer = referer || '';
  for (const k of ['video', 'audio', 'muxed']) for (const r of lists[k]) mergeRep(it[k], r, CAP[k]);
  for (const u of lists.hls) if (!it.hls.includes(u) && it.hls.length < CAP.hls) it.hls.push(u);
  sortReps(it);
  hideDuplicates(t, it);
  return it;
}

/**
 * Adds a CDN track request seen by the sniffer (Facebook / Instagram / Threads).
 * @returns {object|null} the item, or null when the URL is not a Meta CDN video
 */
export function ingestNetwork(t, { url, mime, size, initiator, referer }) {
  const info = parseMetaCdn(url);
  if (!info) return null;
  let track = info.track;
  if (track === 'unknown') track = /^audio\//i.test(mime || '') ? 'audio' : 'muxed';
  const keys = [];
  if (info.asset) keys.push(`asset:${info.asset}`);
  keys.push(`path:${info.path}`);
  let platform = '';
  try {
    platform = platformOf(new URL(initiator || referer || '').hostname);
  } catch {}
  const it = itemFor(t, keys, platform || (/cdninstagram/i.test(url) ? 'ig' : 'fb'));
  const rep = { url: info.base, p: info.height, lw: info.width, codec: info.codec, tag: info.tag, size: size || 0, src: 'net' };
  if (info.track === 'unknown') rep.unsure = true;
  mergeRep(it[track], rep, CAP[track]);
  sortReps(it);
  const now = Date.now();
  it.seen = now;
  // The first range of a file is often a preload of the next video; later ranges mean playback.
  if (!info.ranged || info.rangeStart > 0) it.active = now;
  if (!it.duration && info.duration) it.duration = info.duration;
  if (!it.referer) it.referer = referer || '';
  hideDuplicates(t, it);
  return it;
}

