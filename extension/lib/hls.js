// Minimal HLS (M3U8) parser: master + media playlists. Pure, unit-tested.

function parseAttrs(s) {
  const out = {};
  const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
  let m;
  while ((m = re.exec(s))) out[m[1]] = m[2].startsWith('"') ? m[2].slice(1, -1) : m[2];
  return out;
}

function parseByteRange(str, fallbackOffset) {
  const [len, off] = String(str).split('@');
  const length = parseInt(len, 10);
  if (!Number.isFinite(length)) return null;
  const offset = off !== undefined ? parseInt(off, 10) : fallbackOffset;
  return { length, offset: Number.isFinite(offset) ? offset : 0 };
}

const DRM_KEYFORMATS = /^(com\.apple\.streamingkeydelivery|com\.widevine|com\.microsoft\.playready|urn:uuid:)/i;

/**
 * @param {string} text playlist body
 * @param {string} baseUrl URL the playlist was loaded from (for relative URIs)
 */
export function parseM3U8(text, baseUrl) {
  const lines = String(text)
    .replace(/^﻿/, '')
    .replace(/\r/g, '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length || !lines[0].startsWith('#EXTM3U')) throw new Error('Không phải playlist M3U8');
  const abs = (u) => new URL(u, baseUrl).href;

  const isMaster = lines.some((l) => l.startsWith('#EXT-X-STREAM-INF'));
  if (isMaster) {
    const variants = [];
    const audios = [];
    let drm = false;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (l.startsWith('#EXT-X-STREAM-INF:')) {
        const a = parseAttrs(l.slice(18));
        let uri = '';
        for (let j = i + 1; j < lines.length; j++) {
          if (!lines[j].startsWith('#')) {
            uri = lines[j];
            i = j;
            break;
          }
        }
        if (!uri) continue;
        const [w, h] = (a.RESOLUTION || '').split('x').map((n) => parseInt(n, 10));
        variants.push({
          url: abs(uri),
          bandwidth: parseInt(a['AVERAGE-BANDWIDTH'] || a.BANDWIDTH || '0', 10) || 0,
          width: w || 0,
          height: h || 0,
          codecs: a.CODECS || '',
          frameRate: parseFloat(a['FRAME-RATE'] || '0') || 0,
          audio: a.AUDIO || '',
        });
      } else if (l.startsWith('#EXT-X-MEDIA:')) {
        const a = parseAttrs(l.slice(13));
        if (a.TYPE === 'AUDIO') {
          audios.push({
            groupId: a['GROUP-ID'] || '',
            name: a.NAME || '',
            lang: a.LANGUAGE || '',
            default: a.DEFAULT === 'YES',
            url: a.URI ? abs(a.URI) : '',
          });
        }
      } else if (l.startsWith('#EXT-X-SESSION-KEY:')) {
        const a = parseAttrs(l.slice(19));
        if (a.METHOD && a.METHOD !== 'NONE' && (a.METHOD.startsWith('SAMPLE-AES') || DRM_KEYFORMATS.test(a.KEYFORMAT || ''))) drm = true;
      }
    }
    const seen = new Set();
    const uniq = variants.filter((v) => (seen.has(v.url) ? false : seen.add(v.url)));
    uniq.sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth);
    return { type: 'master', variants: uniq, audios, drm };
  }

  const segments = [];
  let map = null;
  let encrypted = false;
  let drm = false;
  let keyMethod = 'NONE';
  let endList = false;
  let duration = 0;
  let pendingDur = 0;
  let pendingRange = null;
  let lastByteEnd = 0;
  for (const l of lines) {
    if (l.startsWith('#EXTINF:')) {
      pendingDur = parseFloat(l.slice(8)) || 0;
    } else if (l.startsWith('#EXT-X-BYTERANGE:')) {
      pendingRange = parseByteRange(l.slice(17), lastByteEnd);
    } else if (l.startsWith('#EXT-X-MAP:')) {
      const a = parseAttrs(l.slice(11));
      if (a.URI) map = { url: abs(a.URI), byterange: a.BYTERANGE ? parseByteRange(a.BYTERANGE, 0) : null };
    } else if (l.startsWith('#EXT-X-KEY:')) {
      const a = parseAttrs(l.slice(11));
      keyMethod = a.METHOD || 'NONE';
      if (keyMethod !== 'NONE') {
        encrypted = true;
        if (keyMethod.startsWith('SAMPLE-AES') || DRM_KEYFORMATS.test(a.KEYFORMAT || '')) drm = true;
      }
    } else if (l === '#EXT-X-ENDLIST') {
      endList = true;
    } else if (!l.startsWith('#')) {
      const seg = { url: abs(l), duration: pendingDur };
      if (pendingRange) {
        seg.byterange = pendingRange;
        lastByteEnd = pendingRange.offset + pendingRange.length;
      }
      segments.push(seg);
      duration += pendingDur;
      pendingDur = 0;
      pendingRange = null;
    }
  }
  return { type: 'media', segments, map, encrypted, drm, keyMethod, endList, duration };
}

/** Best variant with height <= maxHeight; falls back to the smallest above it. */
export function pickVariant(variants, maxHeight = 1080) {
  if (!variants?.length) return null;
  const withH = variants.filter((v) => v.height);
  if (!withH.length) return [...variants].sort((a, b) => b.bandwidth - a.bandwidth)[0];
  const ok = withH.filter((v) => v.height <= maxHeight).sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth);
  if (ok.length) return ok[0];
  return [...withH].sort((a, b) => a.height - b.height || b.bandwidth - a.bandwidth)[0];
}

export function isFmp4(pl) {
  return !!pl.map || pl.segments.some((s) => /\.(m4s|mp4|m4v|cmfv|m4f)(\?|$)/i.test(s.url));
}
