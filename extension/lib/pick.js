// Element picked on the page ("Chỉ định" tab): cleaning what the picker sent, and finding
// the download entries that belong to it. Pure functions, shared by the service worker,
// the popup and the unit tests.

const VIDEO_KINDS = new Set(['video', 'audio', 'image']);
const IMAGE_HOW = new Set(['img', 'srcset', 'lazy', 'link', 'bg', 'svg']);
const MAX_MEDIA = 60;
const MAX_THUMBS = 6;
const IG_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

const num = (v) => (Number.isFinite(+v) && +v > 0 ? +v : 0);
const str = (v, n) => String(v ?? '').slice(0, n);
const httpUrl = (v) => {
  const s = String(v || '');
  return /^https?:\/\//i.test(s) && s.length < 8000 ? s : '';
};
/** http(s) or blob: address of a media element; small data: images are kept too. */
const mediaUrl = (v) => {
  const s = String(v || '');
  if (/^(https?:\/\/|blob:)/i.test(s) && s.length < 8000) return s;
  if (/^data:image\//i.test(s) && s.length < 1.5e6) return s;
  return '';
};
const list = (v, n) => (Array.isArray(v) ? v.slice(0, n) : []);

/** One media item of a selection (video, audio or image), bounded in size. */
function cleanMedia(i, budget) {
  const kind = VIDEO_KINDS.has(i?.kind) ? i.kind : 'video';
  const thumb = String(i.thumb || '');
  const keepThumb = /^data:image\/jpeg;base64,/.test(thumb) && thumb.length < 300000 && budget.thumbs-- > 0;
  const fits = (u) => !u.startsWith('data:') || (budget.inline += u.length) <= 2e6;
  return {
    kind,
    under: !!i.under, // covered by the selected element, not inside it
    alt: str(i.alt, 120),
    src: mediaUrl(i.src),
    blob: !!i.blob && /^blob:/i.test(String(i.src || '')),
    stream: !!i.stream,
    mseWorker: !!i.mseWorker,
    sources: list(i.sources, 12)
      .map((s) => ({ url: httpUrl(s?.url), type: str(s?.type, 80), label: str(s?.label, 40) }))
      .filter((s) => s.url),
    poster: httpUrl(i.poster),
    thumb: keepThumb ? thumb : '',
    w: num(i.w),
    h: num(i.h),
    duration: num(i.duration),
    live: !!i.live,
    paused: i.paused !== false,
    time: num(i.time),
    shown: { w: num(i.shown?.w), h: num(i.shown?.h) },
    urls: list(i.urls, 10)
      .map((u) => ({ url: mediaUrl(u?.url), how: IMAGE_HOW.has(u?.how) ? u.how : 'img', w: num(u?.w), h: num(u?.h) }))
      .filter((u) => u.url && !/^blob:/i.test(u.url) && fits(u.url)),
    links: list(i.links, 6).map(httpUrl).filter(Boolean),
    near: list(i.near, 6).map(httpUrl).filter(Boolean),
    pageLink: httpUrl(i.pageLink),
  };
}

/** Selector parts and size of an element ("div#id.cls"). */
function cleanEl(e) {
  return {
    tag: str(e?.tag, 30).replace(/[^\w-]/g, '') || 'div',
    id: str(e?.id, 60),
    cls: list(e?.cls, 3).map((c) => str(c, 40)),
    w: num(e?.w),
    h: num(e?.h),
  };
}

/**
 * Keeps only known fields of the picker's message, with bounded sizes (it is stored in
 * the session storage of the tab): the selected element, its path from <html>, and the
 * media of the selection.
 */
export function cleanPick(i = {}) {
  const budget = { inline: 0, thumbs: MAX_THUMBS }; // data: images and frames take room
  // Pickers before element selection sent a single media item.
  const media = Array.isArray(i.media) ? list(i.media, MAX_MEDIA) : i.kind ? [i] : [];
  const path = list(i.path, 40).map(cleanEl);
  return {
    title: str(i.title, 200),
    el: i.el ? cleanEl(i.el) : null,
    path,
    depth: Math.min(Math.floor(num(i.depth)), Math.max(0, path.length - 1)),
    media: media.map((m) => cleanMedia(m || {}, budget)),
  };
}

/** "div#player.a.b" */
export function elLabel(e) {
  if (!e) return '';
  return `${e.tag}${e.id ? `#${e.id}` : ''}${e.cls?.length ? `.${e.cls.join('.')}` : ''}`;
}

/** Instagram shortcode (/p/<code>/, /reel/<code>/) -> numeric media id. */
export function igCodeToId(code) {
  const c = String(code || '').slice(0, 11);
  if (!/^[\w-]{5,11}$/.test(c)) return '';
  let n = 0n;
  for (const ch of c) n = n * 64n + BigInt(IG_ALPHABET.indexOf(ch));
  return n.toString();
}

/** Video ids a link can carry: long numbers (Facebook, TikTok, X) and Instagram shortcodes. */
export function linkIds(urls) {
  const ids = new Set();
  for (const u of urls) {
    let x;
    try {
      x = new URL(u);
    } catch {
      continue;
    }
    const text = `${x.pathname}?${x.search}`;
    for (const m of text.matchAll(/\d{6,25}/g)) ids.add(m[0]);
    const ig = /\/(?:p|reels?|tv)\/([\w-]{5,40})/.exec(x.pathname);
    if (ig) {
      ids.add(ig[1]);
      const id = igCodeToId(ig[1]);
      if (id) ids.add(id);
    }
  }
  return ids;
}

function pathKey(u) {
  try {
    const x = new URL(u);
    return /^https?:$/.test(x.protocol) ? `${x.host}${x.pathname}` : '';
  } catch {
    return '';
  }
}

/**
 * The social-media item (Facebook, Instagram, TikTok, X…) the picked video shows: same id
 * in a link of its post, same file, same length, or the video that was just playing.
 * Returns null when no item fits or two fit equally well.
 */
export function matchSocial(items, pick, now = Date.now()) {
  if (!pick || pick.kind === 'image') return null;
  const soc = (items || []).filter((i) => i.kind === 'social');
  if (!soc.length) return null;
  const ids = linkIds([...(pick.links || []), ...(pick.near || []), pick.pageLink].filter(Boolean));
  const src = pick.blob ? '' : pathKey(pick.src);
  const recent = soc.filter((i) => i.active && now - i.active < 90e3).sort((a, b) => b.active - a.active)[0];
  const playing = !pick.paused || pick.time > 0;
  let best = null;
  let bestScore = 0;
  let tie = false;
  for (const it of soc) {
    let s = 0;
    if ((it.keys || []).some((k) => ids.has(/^vid:[^:]*:(.+)$/.exec(k)?.[1]))) s += 100;
    if (src && [...(it.muxed || []), ...(it.video || [])].some((r) => pathKey(r.url) === src)) s += 100;
    if (pick.duration > 0 && it.duration > 0) {
      const d = Math.abs(pick.duration - it.duration);
      if (d < 0.6) s += 40;
      else if (d < 1.5) s += 25;
      else if (d > 3) s -= 30;
    }
    if (it === recent && playing) s += 20;
    if (s > bestScore) {
      best = it;
      bestScore = s;
      tie = false;
    } else if (s === bestScore && s > 0) tie = true;
  }
  return bestScore >= 20 && !tie ? best : null;
}

/** Page address yt-dlp can download the picked video from: its post link, else the video page. */
export function pickLink(pick) {
  return pick?.links?.[0] || pick?.pageLink || pick?.near?.[0] || '';
}

/**
 * HLS/DASH streams that may belong to a picked "blob:" video: the ones its frame loaded,
 * minus those whose known length differs from the video's.
 */
export function streamsFor(items, pick) {
  const out = (items || []).filter((i) => (i.kind === 'hls' || i.kind === 'dash') && !i.hidden && i.frameId === pick.frameId);
  if (!(pick.duration > 0)) return out;
  return out.filter((i) => {
    const d = i.hls?.duration || i.dash?.duration || 0;
    return !d || Math.abs(d - pick.duration) < 2;
  });
}
