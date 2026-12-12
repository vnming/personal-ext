// Parser for DASH manifests (MPD). Regex-based so it runs in the service worker
// (no DOMParser there). Reads what the UI and downloads need: tracks, duration, live,
// DRM and, for single-file tracks (Facebook / Instagram), each track's BaseURL.

export function parseISODuration(s) {
  const m = String(s || '').match(/^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/);
  if (!m) return 0;
  const [, d, h, mi, se] = m.map((v) => parseFloat(v || '0'));
  return d * 86400 + h * 3600 + mi * 60 + se;
}

export function decodeXml(s) {
  return String(s || '').replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (all, e) => {
    const k = e.toLowerCase();
    if (k === 'amp') return '&';
    if (k === 'lt') return '<';
    if (k === 'gt') return '>';
    if (k === 'quot') return '"';
    if (k === 'apos') return "'";
    const code = k.startsWith('#x') ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
    return Number.isFinite(code) ? String.fromCodePoint(code) : all;
  });
}

function attrs(tag) {
  const o = {};
  const re = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(tag))) {
    const k = m[1].includes(':') ? m[1].split(':').pop() : m[1];
    o[k] = decodeXml(m[2] ?? m[3]);
  }
  return o;
}

function resolve(u, base) {
  try {
    return base ? new URL(u, base).href : new URL(u).href;
  } catch {
    return '';
  }
}

const REP_RE = /<(?:\w+:)?Representation\b[^>]*?(?:\/>|>[\s\S]*?<\/(?:\w+:)?Representation>)/gi;
const BASE_URL_RE = /<(?:\w+:)?BaseURL\b[^>]*>([\s\S]*?)<\/(?:\w+:)?BaseURL>/i;
const firstBaseUrl = (xml) => {
  const m = String(xml || '').match(BASE_URL_RE);
  return m ? decodeXml(m[1]).trim() : '';
};

/**
 * @param {string} xml MPD text
 * @param {string} [baseUrl] URL the manifest came from (for relative BaseURLs)
 */
export function parseMPDSummary(xml, baseUrl = '') {
  const text = String(xml || '');
  if (!/<(?:\w+:)?MPD[\s>]/i.test(text)) throw new Error('Không phải manifest DASH (MPD)');
  const mpdTag = text.match(/<(?:\w+:)?MPD\b[^>]*>/i)[0];
  const mpd = attrs(mpdTag);
  const drm = /<(?:\w+:)?ContentProtection\b/i.test(text);
  const live = mpd.type === 'dynamic';
  const duration = parseISODuration(mpd.mediaPresentationDuration);

  // MPD-level BaseURL: the text before the first Period.
  const head = text.slice(0, Math.max(0, text.search(/<(?:\w+:)?Period\b/i)));
  const mpdBase = firstBaseUrl(head);
  const rootBase = mpdBase ? resolve(mpdBase, baseUrl) : baseUrl;

  const video = [];
  const audio = [];
  const sets = text.match(/<(?:\w+:)?AdaptationSet\b[\s\S]*?<\/(?:\w+:)?AdaptationSet>/gi) || [];
  for (const set of sets) {
    const setAttrs = attrs(set.match(/<(?:\w+:)?AdaptationSet\b[^>]*>/i)[0]);
    const reps = set.match(REP_RE) || [];
    // A BaseURL directly in the AdaptationSet (outside any Representation).
    const setBaseRaw = firstBaseUrl(set.replace(REP_RE, ''));
    const setBase = setBaseRaw ? resolve(setBaseRaw, rootBase) : rootBase;
    for (const rep of reps) {
      const a = { ...setAttrs, ...attrs(rep.match(/<(?:\w+:)?Representation\b[^>]*>/i)[0]) };
      const mime = a.mimeType || '';
      const ct = a.contentType || '';
      const kind = mime.startsWith('video') || ct === 'video' || a.height ? 'video' : mime.startsWith('audio') || ct === 'audio' ? 'audio' : null;
      if (!kind) continue;
      const own = firstBaseUrl(rep);
      const segmented = /<(?:\w+:)?Segment(?:Template|List)\b/i.test(rep) || /<(?:\w+:)?Segment(?:Template|List)\b/i.test(set.match(/<(?:\w+:)?AdaptationSet\b[^>]*>[\s\S]*?(?=<(?:\w+:)?Representation\b)/i)?.[0] || '');
      const t = {
        id: a.id || '',
        width: parseInt(a.width || '0', 10) || 0,
        height: parseInt(a.height || '0', 10) || 0,
        bandwidth: parseInt(a.bandwidth || '0', 10) || 0,
        codecs: a.codecs || '',
        mime,
        lang: a.lang || '',
        quality: a.FBQualityLabel || a.qualityLabel || '',
        // Only a single-file track (SegmentBase) can be fetched as one URL.
        url: own && !segmented ? resolve(own, setBase) : '',
      };
      (kind === 'video' ? video : audio).push(t);
    }
  }
  video.sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth);
  audio.sort((a, b) => b.bandwidth - a.bandwidth);
  return { duration, live, drm, video, audio };
}
