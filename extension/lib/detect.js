// Classifies network responses into media kinds. Pure function, unit-tested.

export const HLS_MIMES = new Set([
  'application/vnd.apple.mpegurl',
  'application/x-mpegurl',
  'application/mpegurl',
  'audio/mpegurl',
  'audio/x-mpegurl',
  'video/mpegurl',
  'video/x-mpegurl',
]);
export const DASH_MIMES = new Set(['application/dash+xml', 'video/vnd.mpeg.dash.mpd']);
const SEGMENT_MIMES = new Set(['video/mp2t', 'video/iso.segment', 'audio/iso.segment']);
const AMBIGUOUS_MIMES = new Set(['', 'application/octet-stream', 'binary/octet-stream', 'application/force-download']);

const RE_HLS = /\.m3u8$/i;
const RE_DASH = /\.mpd$/i;
const RE_VIDEO = /\.(mp4|m4v|webm|mov|mkv|flv|avi|ogv|3gp|wmv)$/i;
const RE_AUDIO = /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac|weba)$/i;
const RE_IMAGE = /\.(jpe?g|png|webp|gif|avif|bmp|svg|heic|tiff?)$/i;
const RE_SEGMENT_EXT = /\.(ts|m4s|m4f|cmfv|cmfa|cmft|fmp4)$/i;
const RE_SEGMENT_NAME = /(?:^|[/_.-])(seg|segment|chunk|frag|fragment|part)[-_]?\d+[^/]*$|\/(init|header)[^/]*\.(mp4|m4s|m4a)$/i;

// Hosts whose media requests are useless to capture directly (handled by yt-dlp instead).
const YTDLP_HOSTS = /(^|\.)googlevideo\.com$/i;

export const MIN_NETWORK_IMAGE_BYTES = 40 * 1024;
const MIN_DIRECT_VIDEO_BYTES = 150 * 1024;
const MIN_DIRECT_AUDIO_BYTES = 100 * 1024;

function pathOf(url) {
  try {
    const u = new URL(url);
    return { path: u.pathname, host: u.hostname, protocol: u.protocol };
  } catch {
    return null;
  }
}

/**
 * @param {{url:string, mime?:string, size?:number, type?:string, status?:number, minImageBytes?:number}} r
 * @returns {{kind:'hls'|'dash'|'video'|'audio'|'image'|'yt'}|null}
 */
export function classify(r) {
  const p = pathOf(r.url);
  if (!p || !/^https?:$/.test(p.protocol)) return null;
  if (r.status && (r.status >= 400 || (r.status >= 300 && r.status < 400))) return null;
  const mime = String(r.mime || '').split(';')[0].trim().toLowerCase();
  const size = Number(r.size) || 0;
  const path = p.path;

  if (YTDLP_HOSTS.test(p.host) && /videoplayback/.test(path)) return { kind: 'yt' };

  if (HLS_MIMES.has(mime) || (RE_HLS.test(path) && (AMBIGUOUS_MIMES.has(mime) || mime.startsWith('text/') || mime.includes('mpegurl')))) {
    return { kind: 'hls' };
  }
  if (DASH_MIMES.has(mime) || (RE_DASH.test(path) && (AMBIGUOUS_MIMES.has(mime) || mime.includes('xml') || mime.startsWith('text/')))) {
    return { kind: 'dash' };
  }
  if (SEGMENT_MIMES.has(mime) || RE_SEGMENT_EXT.test(path)) return null;

  const isVideo = mime.startsWith('video/') || (AMBIGUOUS_MIMES.has(mime) && RE_VIDEO.test(path));
  const isAudio = mime.startsWith('audio/') || (AMBIGUOUS_MIMES.has(mime) && RE_AUDIO.test(path));
  if (isVideo || isAudio) {
    if (RE_SEGMENT_NAME.test(path)) return null;
    if (size && size < (isVideo ? MIN_DIRECT_VIDEO_BYTES : MIN_DIRECT_AUDIO_BYTES)) return null;
    return { kind: isVideo ? 'video' : 'audio' };
  }

  const isImage = mime.startsWith('image/') || (AMBIGUOUS_MIMES.has(mime) && RE_IMAGE.test(path));
  if (isImage && r.type === 'image') {
    const min = r.minImageBytes ?? MIN_NETWORK_IMAGE_BYTES;
    if (size >= min) return { kind: 'image' };
  }
  return null;
}

/** Quick content sniff for playlists served with a wrong type. */
export function sniffPlaylist(text) {
  const head = String(text || '').slice(0, 4096).trimStart();
  if (head.startsWith('#EXTM3U')) return 'hls';
  if (/<MPD[\s>]/i.test(head)) return 'dash';
  return null;
}
