// Facebook / Instagram / Threads CDN video URLs (fbcdn.net, cdninstagram.com).
// Their players fetch DASH tracks as byte ranges of one file per track:
//   .../v/t42.../123_n.mp4?efg=<base64 JSON>&_nc_ht=...&oh=...&bytestart=0&byteend=999
// The "efg" parameter says which video the track belongs to and what it holds.
import { stripRangeParams } from './util.js';

const META_HOST = /(?:^|\.)(?:fbcdn\.net|cdninstagram\.com)$/i;

/** Decodes the base64 JSON "efg" parameter, or returns null. */
export function decodeEfg(value) {
  if (!value) return null;
  try {
    let s = String(value).replace(/-/g, '+').replace(/_/g, '/').replace(/\s/g, '');
    while (s.length % 4) s += '=';
    const bin = atob(s);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    const obj = JSON.parse(new TextDecoder().decode(bytes));
    return obj && typeof obj === 'object' ? obj : null;
  } catch {
    return null;
  }
}

const inRange = (n) => (n >= 144 && n <= 4320 ? n : 0);

/** "p" number (360, 720, 1080…) in an encoding tag such as dash_h264-basic-gen2_720p. */
export function heightFromTag(tag) {
  const m = String(tag || '').match(/(?:^|[._-])(\d{3,4})p(?=[._-]|$)/);
  return m ? inRange(+m[1]) : 0;
}

/** Frame width in progressive tags without a "p" label, e.g. xpv_progressive.INSTAGRAM.CLIPS.C3.720.dash_baseline_1_v1. */
export function widthFromTag(tag) {
  const m = String(tag || '').match(/\.C\d\.(\d{3,4})\./);
  return m ? inRange(+m[1]) : 0;
}

export function codecFromTag(tag) {
  const t = String(tag || '').toLowerCase();
  if (/av1|av01/.test(t)) return 'av1';
  if (/vp9|vp09/.test(t)) return 'vp9';
  if (/hevc|h265|hvc1/.test(t)) return 'hevc';
  if (/h264|avc|baseline|main|high/.test(t)) return 'h264';
  return '';
}

/**
 * Describes a Meta CDN media URL, or returns null for other URLs.
 * track: 'video' (DASH video only), 'audio' (DASH audio only), 'muxed' (progressive file
 * with sound) or 'unknown' (no efg). asset: id shared by the tracks of one video.
 */
export function parseMetaCdn(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (!META_HOST.test(u.hostname) || !/\.(?:mp4|m4a|m4v)$/i.test(u.pathname)) return null;
  const efg = decodeEfg(u.searchParams.get('efg'));
  const tag = String(efg?.vencode_tag || '');
  const asset = String(efg?.xpv_asset_id || efg?.video_id || '');
  let track = 'unknown';
  if (/audio/i.test(tag)) track = 'audio';
  else if (/progressive/i.test(tag)) track = 'muxed';
  else if (tag) track = 'video';
  const bytestart = u.searchParams.get('bytestart');
  return {
    track,
    asset: asset && asset !== 'null' ? asset : '',
    tag,
    height: track === 'audio' ? 0 : heightFromTag(tag),
    width: track === 'audio' ? 0 : widthFromTag(tag),
    codec: track === 'audio' ? '' : codecFromTag(tag),
    duration: Number(efg?.duration_s) || 0,
    base: stripRangeParams(url),
    path: u.pathname,
    ranged: bytestart != null,
    rangeStart: bytestart != null ? Number(bytestart) || 0 : -1,
  };
}

export function isMetaCdn(url) {
  try {
    return META_HOST.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** Platform short name for a page host name, or '' for other sites. */
export function platformOf(host) {
  const h = String(host || '').toLowerCase();
  if (/(?:^|\.)(?:facebook\.com|messenger\.com|fb\.watch)$/.test(h)) return 'fb';
  if (/(?:^|\.)instagram\.com$/.test(h)) return 'ig';
  if (/(?:^|\.)threads\.(?:net|com)$/.test(h)) return 'th';
  if (/(?:^|\.)tiktok\.com$/.test(h)) return 'tt';
  if (/(?:^|\.)(?:x|twitter)\.com$/.test(h)) return 'x';
  return '';
}
