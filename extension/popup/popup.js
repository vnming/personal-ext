// PMT popup: lists media found on the current tab, starts downloads, tools, job list.
import { formatBytes, formatDuration, hostOf, extFromUrl, extFromMime, baseNameFromUrl, mapLimit, sanitizeFilename } from '../lib/util.js';
import { upgradeImageUrl } from '../lib/imgup.js';
import { pickVariant } from '../lib/hls.js';
import { getSettings, setSettings } from '../lib/settings.js';
import { mountSaveLocation } from '../lib/save-ui.js';
import { videoFrame, hlsFrame } from './thumbs.js';
import { matchSocial, pickLink, streamsFor, elLabel } from '../lib/pick.js';
import { ytVideoId, ytThumb } from '../lib/youtube.js';

const svg = (body) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const ICONS = {
  gear: svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'),
  download: svg('<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>'),
  copy: svg('<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>'),
  folder: svg('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
  x: svg('<path d="M18 6 6 18M6 6l12 12"/>'),
  screen: svg('<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>'),
  page: svg('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h8"/>'),
  crop: svg('<path d="M6 2v14a2 2 0 0 0 2 2h14"/><path d="M18 22V8a2 2 0 0 0-2-2H2"/>'),
  target: svg('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2"/><path d="M12 1v4M12 19v4M1 12h4M19 12h4"/>'),
  pipette: svg('<path d="m2 22 1-1h3l9-9"/><path d="M3 21v-3l9-9"/><path d="m15 6 3.4-3.4a2.1 2.1 0 1 1 3 3L18 9l.4.4a2.1 2.1 0 1 1-3 3l-3.8-3.8a2.1 2.1 0 1 1 3-3z"/>'),
};

const $ = (s) => document.querySelector(s);
const MEDIA = new Set(['video', 'audio', 'hls', 'dash']);
const MAX_TILES = 400;

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'html') el.innerHTML = v; // trusted constants only (icons)
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

async function send(msg) {
  const r = await chrome.runtime.sendMessage(msg);
  if (r?.error) throw new Error(r.error);
  return r;
}

const S = {
  tab: null,
  data: { items: [], mse: [], jobs: [], drm: null, yt: false },
  settings: {},
  helper: { ok: false },
  scan: { images: [], videos: [], blobVideos: [], error: '', done: false },
  probe: new Map(),
  thumbs: new Map(), // item URL -> preview image (frame from the page, poster, or one PMT took)
  thumbTried: new Set(), // URLs PMT already tried to take a frame of
  imgDims: new Map(),
  selected: new Set(),
  pickSel: { key: '', urls: new Set() }, // images selected in the "Chỉ định" grid
  ytv: { id: '', info: null, loading: false, error: '', needHelper: false }, // YouTube video of the tab
  choice: new Map(), // item id -> selected quality index/value
  refererReady: Promise.resolve(),
  lastImageKey: '',
};

const helperOk = () => !!(S.helper.ok && S.helper.ytdlp);
const pageTitle = () => sanitizeFilename((S.tab?.title || hostOf(S.tab?.url || '') || 'video').trim(), 100);

function notice(text, type = '') {
  return h('div', { class: `notice ${type}` }, text);
}

let toastTimer = null;
function toast(text, type = 'info') {
  const box = $('#notices');
  let t = document.getElementById('toast');
  if (!t) {
    t = notice('', type);
    t.id = 'toast';
    box.prepend(t);
  }
  t.className = `notice ${type}`;
  t.textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.remove(), 4000);
}

// ================================================================ data
async function refreshData() {
  try {
    const d = await send({ type: 'popup:get', tabId: S.tab.id });
    S.data = d;
    S.settings = d.settings || {};
    S.helper = d.helper || { ok: false };
  } catch (e) {
    toast(`Không đọc được dữ liệu: ${e.message}`, 'err');
  }
}

async function scanPage() {
  S.scan = { images: [], videos: [], blobVideos: [], error: '', done: false };
  if (!/^(https?|file):/.test(S.tab.url || '')) {
    S.scan.error = 'Đây là trang hệ thống của trình duyệt – không quét được.';
    S.scan.done = true;
    return;
  }
  try {
    const res = await chrome.scripting.executeScript({ target: { tabId: S.tab.id, allFrames: true }, files: ['content/scanner.js'] });
    const imgs = new Map();
    const vids = new Map();
    for (const r of res) {
      const v = r.result;
      if (!v) continue;
      for (const im of v.images || []) {
        const cur = imgs.get(im.url);
        if (cur) {
          cur.w = Math.max(cur.w, im.w);
          cur.h = Math.max(cur.h, im.h);
        } else imgs.set(im.url, { ...im });
      }
      for (const vd of v.videos || []) {
        const cur = vids.get(vd.url);
        if (!cur) vids.set(vd.url, vd);
        else if (!cur.thumb && vd.thumb) cur.thumb = vd.thumb;
      }
      S.scan.blobVideos.push(...(v.blobVideos || []));
    }
    S.scan.images = [...imgs.values()];
    S.scan.videos = [...vids.values()];
    // A frame of what the page shows now beats an older one; a poster only fills a gap.
    for (const vd of S.scan.videos) {
      if (vd.thumb) S.thumbs.set(vd.url, vd.thumb);
      else if (vd.poster && !S.thumbs.has(vd.url)) S.thumbs.set(vd.url, vd.poster);
    }
  } catch (e) {
    S.scan.error = `Không quét được trang: ${e.message}`;
  }
  S.scan.done = true;
}

// ================================================================ header / notices
function renderHelper() {
  const chip = $('#helperChip');
  const ok = helperOk();
  const wait = !ok && !!S.helper.pending; // first check ever, still running
  chip.classList.toggle('ok', ok);
  chip.classList.toggle('bad', !ok && !wait);
  chip.classList.toggle('wait', wait);
  chip.querySelector('span').textContent = ok ? 'Helper' : wait ? 'Đang kiểm tra…' : 'Chưa có helper';
  chip.title = ok
    ? `Helper ${S.helper.version || ''}\nyt-dlp ${S.helper.ytdlp}\nffmpeg ${S.helper.ffmpeg || 'không có'}`
    : wait
      ? 'Đang kết nối helper…'
      : `${S.helper.error || 'Chưa kết nối helper'}\nBấm để kiểm tra lại / xem hướng dẫn.`;
}

function renderNotices() {
  const box = $('#notices');
  const keep = document.getElementById('toast');
  box.replaceChildren();
  if (keep) box.append(keep);
  if (S.scan.error) box.append(notice(S.scan.error, 'warn'));
  if (S.data.drm) {
    box.append(notice(`Trang này dùng DRM (${S.data.drm}). Nội dung được bảo vệ không tải được; PMT chỉ tải nội dung không mã hoá.`, 'warn'));
  }
  if (S.data.yt && !helperOk() && !S.helper.pending && !ytVideoId(S.tab?.url || '')) {
    box.append(notice('Trang YouTube dùng giao thức stream riêng. Cài helper (yt-dlp) để tải đến 1080p – xem Cài đặt.', 'warn'));
  }
  const hasMse = (S.data.mse || []).some((s) => s.tracks?.length);
  const hasSocial = (S.data.items || []).some((i) => i.kind === 'social');
  if (S.scan.blobVideos.length && !hasMse && !hasSocial && !S.data.yt) {
    box.append(
      notice('Có video dạng blob nhưng chưa bắt được luồng. Tải lại trang (F5) rồi phát video, hoặc dùng yt-dlp nếu trang được hỗ trợ.', 'info'),
    );
  }
}

// ================================================================ videos
function videoEntries() {
  const items = (S.data.items || []).filter((i) => MEDIA.has(i.kind) && !i.hidden);
  const known = new Set(items.map((i) => i.url));
  for (const v of S.scan.videos) {
    if (known.has(v.url)) continue;
    const kind = /\.m3u8(\?|$)/i.test(v.url) ? 'hls' : /\.mpd(\?|$)/i.test(v.url) ? 'dash' : v.kind;
    items.push({ id: `dom:${v.url}`, kind, url: v.url, dom: v, referer: S.tab.url, size: 0 });
  }
  const rank = (i) =>
    (i.kind === 'hls' ? (i.hls?.type === 'master' ? 5e12 : 4e12) : i.kind === 'dash' ? 3e12 : i.kind === 'video' ? 2e12 : 1e12) + (i.size || 0);
  return items.sort((a, b) => rank(b) - rank(a));
}

function kindLabel(it) {
  if (it.kind === 'hls') return 'HLS';
  if (it.kind === 'dash') return 'DASH';
  const e = extFromUrl(it.url) || extFromMime(it.mime);
  return (e || it.kind).toUpperCase().slice(0, 5);
}

function labelFor(it) {
  if (it.kind === 'hls') {
    if (it.hls?.type === 'master') return `Luồng HLS · ${it.hls.variants.length} chất lượng`;
    return 'Luồng HLS';
  }
  if (it.kind === 'dash') return `Luồng DASH${it.dash ? ` · ${it.dash.video.length} chất lượng` : ''}`;
  const name = baseNameFromUrl(it.url) || S.tab.title || 'media';
  return it.pickLabel ? `${name} (${it.pickLabel})` : name;
}

function subFor(it) {
  const parts = [];
  if (it.kind === 'hls' && it.hls) {
    if (it.hls.type === 'master') {
      const best = pickVariant(it.hls.variants, S.settings.maxHeight || 1080);
      if (best?.height) parts.push(`tối đa ${best.height}p`);
      if (it.hls.audios.some((a) => a.url)) parts.push('audio tách riêng');
    } else {
      if (it.hls.duration) parts.push(formatDuration(it.hls.duration));
      parts.push(`${it.hls.segments} đoạn`);
      if (it.hls.encrypted) parts.push('mã hoá AES');
      if (it.hls.live) parts.push('LIVE');
    }
  } else if (it.kind === 'dash' && it.dash) {
    if (it.dash.duration) parts.push(formatDuration(it.dash.duration));
    if (it.dash.video[0]?.height) parts.push(`tối đa ${it.dash.video[0].height}p`);
    if (it.dash.live) parts.push('LIVE');
  } else {
    const p = S.probe.get(it.url) || pageDims(it);
    if (p?.h) parts.push(`${p.w}×${p.h}`);
    if (p?.d && Number.isFinite(p.d)) parts.push(formatDuration(p.d));
    if (it.size) parts.push(formatBytes(it.size));
  }
  parts.push(hostOf(it.url));
  return parts.filter(Boolean).join(' · ');
}

/** Size and length the page's own <video> element reports for this URL. */
function pageDims(it) {
  const v = it.dom?.w ? it.dom : S.scan.videos.find((x) => x.url === it.url && x.w);
  return v ? { w: v.w, h: v.h, d: v.duration } : null;
}

function isDrm(it) {
  return !!(it.hls?.drm || it.dash?.drm);
}

function pickAudio(hls, v) {
  const group = hls.audios.filter((a) => a.url && (!v.audio || a.groupId === v.audio));
  return group.find((a) => a.default) || group[0] || null;
}

function qualitySelect(it) {
  let opts = [];
  if (it.kind === 'hls' && it.hls?.type === 'master' && it.hls.variants.length > 1) {
    const best = pickVariant(it.hls.variants, S.settings.maxHeight || 1080);
    opts = it.hls.variants.map((v, i) => ({
      value: String(i),
      label: `${v.height ? `${v.height}p` : 'Không rõ'}${v.bandwidth ? ` · ${Math.round(v.bandwidth / 1000)} kbps` : ''}`,
      def: v === best,
    }));
  } else if (it.kind === 'dash' && it.dash?.video.length > 1) {
    const heights = [...new Set(it.dash.video.map((v) => v.height).filter(Boolean))];
    const max = S.settings.maxHeight || 1080;
    const def = heights.find((x) => x <= max) ?? heights[heights.length - 1];
    opts = heights.map((x) => ({ value: String(x), label: `${x}p`, def: x === def }));
  }
  if (!opts.length) return null;
  const saved = S.choice.get(it.id);
  const sel = h('select', { 'aria-label': 'Chất lượng', onchange: (e) => S.choice.set(it.id, e.target.value) });
  for (const o of opts) sel.append(h('option', { value: o.value, selected: saved ? saved === o.value : o.def }, o.label));
  return sel;
}

async function onDownload(it, sel, btn) {
  btn.disabled = true;
  const referer = it.referer || S.tab.url;
  const title = pageTitle();
  try {
    if (it.kind === 'hls') {
      const v = it.hls?.type === 'master' ? it.hls.variants[sel ? +sel.value : it.hls.variants.indexOf(pickVariant(it.hls.variants, S.settings.maxHeight))] : null;
      if (helperOk() && S.settings.preferHelper && !it.inline) {
        await send({ type: 'dl:helper', url: it.url, referer, pageUrl: S.tab.url, title, maxHeight: v?.height || S.settings.maxHeight, kind: 'hls' });
      } else if (v) {
        const audio = pickAudio(it.hls, v);
        await send({ type: 'dl:hls', playlistUrl: v.url, audioUrl: audio?.url, referer, title: `${title}${v.height ? ` [${v.height}p]` : ''}` });
      } else {
        await send({ type: 'dl:hls', tabId: S.tab.id, itemId: it.dom ? undefined : it.id, playlistUrl: it.dom ? it.url : undefined, referer, title, maxHeight: S.settings.maxHeight });
      }
    } else if (it.kind === 'dash') {
      if (!helperOk()) throw new Error('Luồng DASH cần helper (yt-dlp + ffmpeg) để tải và ghép.');
      await send({ type: 'dl:helper', url: it.url, referer, pageUrl: S.tab.url, title, maxHeight: sel ? +sel.value : S.settings.maxHeight, kind: 'dash' });
    } else {
      const ext = extFromUrl(it.url) || extFromMime(it.mime) || (it.kind === 'audio' ? 'mp3' : 'mp4');
      const p = S.probe.get(it.url);
      const name = `${title}${p?.h ? ` [${p.h}p]` : ''}`;
      await send({ type: 'dl:direct', url: it.url, referer, name, ext, kind: it.kind, title: `${name}.${ext}` });
    }
    btn.textContent = 'Đã thêm ✓';
    toast('Đã thêm vào danh sách Tải xuống.', 'info');
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    setTimeout(() => {
      btn.disabled = false;
      btn.textContent = 'Tải';
    }, 1500);
  }
}

// ---------------------------------------------------------------- previews

/** Preview of the biggest "blob:" video on the page (the player that plays the streams). */
function mainBlobThumb() {
  const b = S.scan.blobVideos.filter((x) => x.thumb || x.poster).sort((x, y) => (y.area || 0) - (x.area || 0))[0];
  return b ? b.thumb || b.poster : '';
}

function thumbOf(it) {
  const own = S.thumbs.get(it.url);
  if (own) return own;
  // A playlist is played by the page's player: its frame is the stream's frame.
  return it.kind === 'hls' || it.kind === 'dash' ? mainBlobThumb() : '';
}

function mseThumb(s) {
  const m = s.src && pickOf(S.data.pick)?.media.find((x) => x.blob && x.src === s.src && (x.thumb || x.poster));
  if (m) return m.thumb || m.poster;
  const b = S.scan.blobVideos.find((x) => s.src && x.src === s.src);
  return (b && (b.thumb || b.poster)) || mainBlobThumb();
}

/** Thumbnail with the item's kind label on it; data-thumb lets a later frame replace it. */
function thumbBox(key, url, label, cls) {
  const box = h('div', { class: 'thumb-wrap wide' }, thumbImg(url), h('span', { class: `badge ${cls}` }, label));
  box.dataset.thumb = key;
  return box;
}

function setThumb(key, url) {
  S.thumbs.set(key, url);
  for (const box of document.querySelectorAll('[data-thumb]')) {
    if (box.dataset.thumb === key) box.firstChild.replaceWith(thumbImg(url));
  }
}

/** Takes frames of HLS streams nobody shows a picture of (fMP4 only, a few at a time). */
async function previewHls(items) {
  const todo = items.filter((i) => i.kind === 'hls' && !i.hidden && !i.inline && !i.hls?.drm && !thumbOf(i) && !S.thumbTried.has(i.url)).slice(0, 4);
  if (!todo.length || !S.scan.done) return; // the page's own picture comes first
  for (const i of todo) S.thumbTried.add(i.url);
  await S.refererReady;
  await mapLimit(todo, 2, async (it) => {
    const r = await hlsFrame(it.url).catch(() => null);
    if (r?.thumb) setThumb(it.url, r.thumb);
  });
}

function renderVideoItem(it, thumb = '') {
  const drm = isDrm(it);
  const sel = drm ? null : qualitySelect(it);
  const sub = h('div', { class: 'sub', title: it.url }, subFor(it));
  const extra = [];
  if (drm) extra.push(h('div', { class: 'sub warn' }, 'Có DRM – PMT không hỗ trợ tải nội dung này.'));
  else if (it.error) extra.push(h('div', { class: 'sub err' }, `Không đọc được playlist: ${it.error}`));
  else if (it.kind === 'dash' && !helperOk()) extra.push(h('div', { class: 'sub warn' }, 'Cần helper để tải luồng DASH.'));
  else if (it.kind === 'hls' && it.hls?.encrypted && !helperOk()) extra.push(h('div', { class: 'sub warn' }, 'Luồng mã hoá AES – cần helper.'));
  else if (it.kind === 'hls' && it.hls?.live && !helperOk()) extra.push(h('div', { class: 'sub warn' }, 'Luồng trực tiếp – cần helper để ghi.'));

  const btn = h('button', { class: 'btn primary', type: 'button', disabled: drm }, 'Tải');
  btn.addEventListener('click', () => onDownload(it, sel, btn));
  const copyBtn = h('button', {
    class: 'ibtn',
    type: 'button',
    title: 'Copy URL',
    html: ICONS.copy,
    onclick: async () => {
      await navigator.clipboard.writeText(it.url);
      toast('Đã copy URL.');
    },
  });
  const audio = it.kind === 'audio';
  return h(
    'div',
    { class: audio ? 'item' : 'item has-thumb' },
    audio ? h('span', { class: `kind ${it.kind}` }, kindLabel(it)) : thumbBox(it.url, thumb || thumbOf(it), kindLabel(it), it.kind),
    h('div', { class: 'meta' }, h('div', { class: 'title', title: labelFor(it) }, labelFor(it)), sub, sel, extra),
    h('div', { class: 'actions' }, btn, copyBtn),
  );
}

/** Running page download ("blob:" video) of a media source in this tab, if any. */
function grabJobOf(s) {
  return (S.data.jobs || []).find((j) => (j.type === 'grab' || j.type === 'mse') && j.status === 'running' && j.tabId === S.tab.id && j.msKey === s.key);
}

function grabStatus(s, row) {
  const job = grabJobOf(s);
  const btn = row.querySelector('.grab-btn');
  const st = row.querySelector('.grab-st');
  const bar = row.querySelector('.bar');
  btn.disabled = !!job || !!s.drm || !!s.video?.live;
  btn.textContent = job ? 'Đang tải…' : 'Tải';
  bar.hidden = !job;
  st.hidden = !job;
  st.classList.remove('err');
  if (!job) {
    // The last attempt failed a moment ago: say why next to the button.
    const last = (S.data.jobs || []).find((j) => (j.type === 'grab' || j.type === 'mse') && j.tabId === S.tab.id && j.msKey === s.key);
    if (last?.status === 'error' && Date.now() - (last.updated || 0) < 5 * 60e3) {
      st.hidden = false;
      st.classList.add('err');
      st.textContent = `Lỗi: ${last.error || 'không rõ'}`;
    }
    return;
  }
  const p = Math.min(1, Math.max(0, job.progress || 0));
  bar.classList.toggle('indet', !p);
  bar.firstChild.style.transform = p ? `scaleX(${p.toFixed(3)})` : '';
  st.textContent = [p ? `${Math.round(p * 100)}%` : '', job.stage].filter(Boolean).join(' · ');
}

/** Updates the progress of blob-video rows in place (keeps the rest of the list as is). */
function syncGrabRows() {
  for (const row of document.querySelectorAll('.item[data-ms]')) {
    const s = (S.data.mse || []).find((x) => x.key === row.dataset.ms);
    if (s) grabStatus(s, row);
  }
}

function renderMseItem(s) {
  const v = s.video;
  const AUDIO_CODEC = /mp4a|opus|vorbis|ac-3|ec-3|flac/i;
  const kinds = s.tracks.map((t) => (t.kind === 'video' ? (AUDIO_CODEC.test(t.mime) ? 'video + audio' : 'video') : t.kind === 'audio' ? 'audio' : 'track')).join(' + ');
  const info = [v?.w ? `${v.w}×${v.h}` : '', v?.duration ? formatDuration(v.duration) : '', kinds].filter(Boolean).join(' · ');
  const warn = s.drm ? 'Có DRM – PMT không hỗ trợ tải nội dung này.' : v?.live ? 'Luồng trực tiếp – không có điểm kết thúc để tải hết. Dùng helper (yt-dlp) nếu trang được hỗ trợ.' : '';
  const btn = h('button', { class: 'btn primary grab-btn', type: 'button' }, 'Tải');
  const row = h(
    'div',
    { class: 'item has-thumb' },
    thumbBox(`ms:${s.key}`, mseThumb(s), 'Blob', 'mse'),
    h(
      'div',
      { class: 'meta' },
      h('div', { class: 'title', title: S.tab.title || '' }, S.tab.title || 'Video trên trang'),
      h('div', { class: 'sub' }, info || 'Video dạng blob'),
      warn ? h('div', { class: 'sub warn wrap' }, warn) : null,
      h('div', { class: 'bar', hidden: true }, h('i')),
      h('div', { class: 'sub wrap grab-st', hidden: true }),
    ),
    h('div', { class: 'actions' }, btn),
  );
  row.dataset.ms = s.key;
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      await send({ type: 'dl:grab', tabId: S.tab.id, frameId: s.frameId, msId: s.msId });
      S.data.jobs = await send({ type: 'jobs:list' });
      renderJobs();
      toast('Đang tải toàn bộ video – xem tiến trình ở đây hoặc tab Tải xuống.', 'info');
    } catch (e) {
      toast(e.message, 'err');
      btn.disabled = false;
    }
  });
  grabStatus(s, row);
  return row;
}

// ================================================================ social media
const PLATFORM = { fb: 'Facebook', ig: 'Instagram', th: 'Threads', tt: 'TikTok', x: 'X' };
// "p" of a track: short side of the frame (1080 for a 1080x1920 story), else the URL label.
const shortSide = (r) => (r.w && r.h ? Math.min(r.w, r.h) : r.h || r.p || 0);
function codecOf(r) {
  const c = String(r.codecs || r.codec || '').toLowerCase();
  if (/^(av01|av1)/.test(c)) return 'av1';
  if (/^(vp09|vp9)/.test(c)) return 'vp9';
  if (/^(hev1|hvc1|hevc|h265|bytevc1)/.test(c)) return 'hevc';
  if (/^(avc|h264)/.test(c)) return 'h264';
  return '';
}

function socialEntries() {
  return (S.data.items || [])
    .filter((i) => i.kind === 'social')
    .sort((a, b) => (b.active || 0) - (a.active || 0) || (b.seen || 0) - (a.seen || 0) || (b.ts || 0) - (a.ts || 0));
}

/** Download choices for one social video, best first, with the default marked. */
function socialOptions(it) {
  const max = S.settings.maxHeight || 1080;
  const preferH264 = S.settings.preferH264 !== false;
  const audio = (it.audio || [])[0] || null;
  const opts = [];
  const score = (r) => (preferH264 && codecOf(r) === 'h264' ? 1e12 : 0) + (r.bw || 0) + (r.size || 0) / 1e6;
  const byP = new Map();
  for (const v of it.video || []) {
    const p = shortSide(v);
    const cur = byP.get(p);
    if (!cur || score(v) > score(cur)) byP.set(p, v);
  }
  for (const [p, v] of [...byP].sort((a, b) => b[0] - a[0])) {
    const c = codecOf(v);
    opts.push({ type: 'dash', p, v, a: audio, label: `${p ? `${p}p` : 'Video'}${c ? ` ${c.toUpperCase()}` : ''} · ${audio ? 'hình + tiếng (ghép)' : 'không có tiếng'}` });
  }
  const seenP = new Set();
  for (const m of it.muxed || []) {
    const p = shortSide(m);
    const key = p || m.q || m.url;
    if (seenP.has(key)) continue;
    seenP.add(key);
    const q = p ? `${p}p` : m.q === 'hd' ? 'HD' : m.q === 'sd' ? 'SD' : 'MP4';
    opts.push({ type: 'muxed', p, m, label: `${q} · có tiếng, 1 file${m.unsure ? ' (chưa rõ)' : ''}` });
  }
  if (audio) opts.push({ type: 'audio', p: 0, a: audio, label: 'Chỉ tiếng (m4a)' });
  for (const u of it.hls || []) opts.push({ type: 'hls', p: 0, url: u, label: 'Luồng HLS (tự chọn ≤ giới hạn)' });

  const est = (o) => o.p || (o.type === 'muxed' ? (o.m.q === 'hd' ? 720 : o.m.q === 'sd' ? 360 : 0) : 0);
  const cands = opts.filter((o) => o.type === 'muxed' || (o.type === 'dash' && o.a) || o.type === 'hls');
  const under = cands.filter((o) => est(o) && est(o) <= max);
  const pool = under.length ? under : cands.length ? cands : opts;
  const def = [...pool].sort((a, b) => est(b) - est(a) || (a.type === 'muxed' ? -1 : b.type === 'muxed' ? 1 : 0))[0];
  return opts.map((o) => ({ ...o, def: o === def }));
}

function socialName(it) {
  const title = (it.title || '').replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const parts = [it.owner, title].filter(Boolean);
  if (!parts.length) parts.push(`${PLATFORM[it.platform] || 'Video'} ${pageTitle()}`);
  return sanitizeFilename(parts.join(' - '), 100);
}

async function onSocialDownload(it, o, btn) {
  btn.disabled = true;
  const referer = it.referer || S.tab.url;
  const name = `${socialName(it)}${o.p ? ` [${o.p}p]` : ''}`;
  try {
    if (o.type === 'dash' && o.a) {
      await send({ type: 'dl:mux', videoUrl: o.v.url, audioUrl: o.a.url, referer, name, title: `${name}.mp4` });
    } else if (o.type === 'dash') {
      await send({ type: 'dl:direct', url: o.v.url, referer, name, ext: 'mp4', kind: 'video', title: `${name}.mp4` });
    } else if (o.type === 'muxed') {
      await send({ type: 'dl:direct', url: o.m.url, referer, name, ext: 'mp4', kind: 'video', title: `${name}.mp4` });
    } else if (o.type === 'audio') {
      await send({ type: 'dl:direct', url: o.a.url, referer, name: `${socialName(it)} (audio)`, ext: 'm4a', kind: 'audio', title: `${socialName(it)}.m4a` });
    } else if (o.type === 'hls') {
      await send({ type: 'dl:hls', playlistUrl: o.url, referer, title: name, maxHeight: S.settings.maxHeight });
    }
    btn.textContent = 'Đã thêm ✓';
    toast('Đã thêm vào danh sách Tải xuống.', 'info');
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    setTimeout(() => {
      btn.disabled = false;
      btn.textContent = 'Tải';
    }, 1500);
  }
}

// Some CDNs refuse thumbnails embedded in other pages: fetch them (host permission) instead.
function thumbImg(url) {
  if (!url) return h('span', { class: 'thumb ph', 'aria-hidden': 'true' }, '▶');
  const img = h('img', { class: 'thumb', alt: '', loading: 'lazy', decoding: 'async' });
  img.addEventListener(
    'error',
    async () => {
      try {
        const r = await fetch(url, { credentials: 'omit' });
        if (r.ok) img.src = URL.createObjectURL(await r.blob());
      } catch {}
    },
    { once: true },
  );
  img.src = url;
  return img;
}

function renderSocialItem(it, playing) {
  const opts = socialOptions(it);
  const saved = S.choice.get(it.id);
  const sel = h('select', { 'aria-label': 'Chất lượng', onchange: (e) => S.choice.set(it.id, e.target.value) });
  opts.forEach((o, i) => sel.append(h('option', { value: String(i), selected: saved != null ? saved === String(i) : o.def }, o.label)));
  const best = opts.find((o) => o.def);
  const plat = PLATFORM[it.platform] || 'Video';
  const title = it.title ? it.title.replace(/\s+/g, ' ') : `Video ${plat}`;
  const bits = [];
  if (it.owner) bits.push(it.owner);
  if (it.duration) bits.push(formatDuration(it.duration));
  if (best?.p) bits.push(`tối đa ${Math.max(...opts.map((o) => o.p || 0))}p`);
  const sub = h('div', { class: 'sub' }, playing ? h('span', { class: 'live' }, 'Đang phát') : null, playing && bits.length ? ' · ' : '', bits.join(' · '));
  const btn = h('button', { class: 'btn primary', type: 'button', disabled: !opts.length }, 'Tải');
  btn.addEventListener('click', () => {
    const o = opts[+sel.value] || best;
    if (o) onSocialDownload(it, o, btn);
  });
  const copyBtn = h('button', {
    class: 'ibtn',
    type: 'button',
    title: 'Copy URL của lựa chọn',
    html: ICONS.copy,
    onclick: async () => {
      const o = opts[+sel.value] || best;
      const url = o?.m?.url || o?.v?.url || o?.a?.url || o?.url || '';
      if (!url) return;
      await navigator.clipboard.writeText(url);
      toast('Đã copy URL (có hạn dùng của trang).');
    },
  });
  return h(
    'div',
    { class: `item soc${playing ? ' playing' : ''}` },
    h('div', { class: 'thumb-wrap' }, thumbImg(it.thumb), h('span', { class: `plat ${it.platform || ''}` }, (it.platform || '').toUpperCase())),
    h('div', { class: 'meta' }, h('div', { class: 'title', title }, title), sub, opts.length ? sel : h('div', { class: 'sub warn' }, 'Chưa có link tải. Hãy phát video vài giây.')),
    h('div', { class: 'actions' }, btn, copyBtn),
  );
}

let probing = false;
/** Size and length of direct files, and a preview frame when the page gave none. */
async function probeVideos(items) {
  const known = (i) => S.probe.has(i.url) || !!pageDims(i);
  const todo = items.filter((i) => (i.kind === 'video' || i.kind === 'audio') && !S.thumbTried.has(i.url) && (!known(i) || (i.kind === 'video' && !S.thumbs.has(i.url))));
  if (!todo.length || probing || !S.scan.done) return; // the page's own picture comes first
  probing = true;
  for (const i of todo) S.thumbTried.add(i.url);
  await S.refererReady;
  await mapLimit(todo.slice(0, 12), 3, async (it) => {
    // CORS mode first (needed to draw the frame); some servers refuse it, then metadata only.
    const r = (await videoFrame(it.url)) || (await videoFrame(it.url, { cors: false, timeout: 8000 }));
    if (!r) return;
    const newDims = !S.probe.get(it.url) && !pageDims(it);
    S.probe.set(it.url, { w: r.w, h: r.h, d: r.d });
    if (r.thumb && !S.thumbs.has(it.url)) setThumb(it.url, r.thumb);
    if (newDims) renderVideos();
  });
  probing = false;
}

function renderVideos() {
  const list = $('#videoList');
  const items = videoEntries();
  const soc = socialEntries();
  const onYt = !!ytVideoId(S.tab?.url || '');
  renderYtVideo();
  // YouTube's player cannot be made to load the whole video again: its stream is not offered.
  const mse = onYt ? [] : (S.data.mse || []).filter((s) => s.tracks?.length);
  // "Playing": the most recently played video, if it played in the last 90 seconds.
  const playingId = soc[0]?.active && Date.now() - soc[0].active < 90e3 ? soc[0].id : null;
  // On social sites the recorded stream is only a fallback: list it after the videos.
  const mseFirst = !soc.length;
  list.replaceChildren(
    ...(mseFirst ? mse.map(renderMseItem) : []),
    ...soc.slice(0, 60).map((it) => renderSocialItem(it, it.id === playingId)),
    ...items.map((it) => renderVideoItem(it)),
    ...(mseFirst ? [] : mse.map(renderMseItem)),
  );
  if (soc.length > 60) list.append(h('p', { class: 'empty' }, `Hiển thị 60/${soc.length} video mạng xã hội gần nhất.`));
  const n = items.length + mse.length + soc.length + (onYt ? 1 : 0);
  $('#videoCount').textContent = n || '';
  $('#mediaCount').textContent = n || '';
  if (!n) {
    list.append(
      h('p', { class: 'empty' }, S.scan.done ? 'Chưa thấy video. Hãy phát video trên trang rồi bấm "Quét lại".' : 'Đang quét…'),
    );
  }
  probeVideos(items);
  previewHls(items);
  if (!$('#sub-pick').hidden) renderPick();
}

// ================================================================ "Chỉ định": an element picked on the page
const IMAGE_HOW = {
  img: 'Ảnh đang hiển thị',
  srcset: 'Bản lớn nhất trong srcset',
  lazy: 'Bản gốc khai báo trong trang',
  link: 'Ảnh gốc từ liên kết',
  bg: 'Ảnh nền CSS',
  svg: 'Ảnh trong SVG',
};

/** The stored pick; picks of older versions held a single media item. */
function pickOf(raw) {
  if (!raw) return null;
  return Array.isArray(raw.media) ? raw : { ...raw, el: null, path: [], depth: 0, media: [raw] };
}

async function startPick() {
  const b = $('#pickStart');
  b.disabled = true;
  try {
    await send({ type: 'pick:start', tabId: S.tab.id });
    setTimeout(() => window.close(), 60); // the page needs the mouse now
  } catch (e) {
    toast(`Không chọn được trên trang này: ${e.message}`, 'err');
    b.disabled = false;
  }
}

async function clearPick() {
  await send({ type: 'pick:clear', tabId: S.tab.id }).catch(() => {});
  S.data.pick = null;
  renderPick();
}

let depthBusy = false;
/** Moves the selection to the element at `depth` of its path (the page collects its media again). */
async function setDepth(depth) {
  const p = pickOf(S.data.pick);
  if (depthBusy || !p?.path.length || depth < 0 || depth >= p.path.length || depth === p.depth) return;
  depthBusy = true;
  try {
    S.data.pick = await send({ type: 'pick:depth', tabId: S.tab.id, depth });
    renderPick();
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    depthBusy = false;
  }
}

const highlight = (depth) => send({ type: 'pick:highlight', tabId: S.tab.id, depth }).catch(() => {});
const unhighlight = () => send({ type: 'pick:highlight', tabId: S.tab.id, off: true }).catch(() => {});

/** "div#id.cls" with the inspector's colours. */
function elNode(e) {
  return h('span', { class: 'eln' }, h('span', { class: 'tag' }, e.tag), e.id ? h('span', { class: 'id' }, `#${e.id}`) : null, e.cls?.length ? h('span', { class: 'cls' }, `.${e.cls.join('.')}`) : null);
}

function mediaCount(media) {
  const n = (k) => media.filter((m) => m.kind === k).length;
  return [n('video') ? `${n('video')} video` : '', n('audio') ? `${n('audio')} audio` : '', n('image') ? `${n('image')} ảnh` : ''].filter(Boolean).join(' · ');
}

function pickHead(p) {
  const bits = [];
  let preview = null;
  if (p.el?.w) bits.push(`${p.el.w}×${p.el.h} trên trang`);
  bits.push(mediaCount(p.media) || 'không có video hay ảnh');
  const frameHost = hostOf(p.frameUrl || '');
  if (frameHost && frameHost !== hostOf(S.tab.url || '')) bits.push(`trong khung ${frameHost}`);
  bits.push(`chọn lúc ${new Date(p.at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}`);
  const only = p.media.length === 1 && p.media[0].kind === 'image' ? p.media[0].urls[0] : null;
  if (only) preview = h('div', { class: 'pick-prev' }, thumbImg(only.url));
  const title = p.el ? elNode(p.el) : p.media[0]?.kind === 'image' ? 'Ảnh đã chọn' : 'Video đã chọn';
  return h('div', { class: 'pick-sum' }, preview, h('div', { class: 'meta' }, h('div', { class: 'title' }, title), h('div', { class: 'sub wrap' }, bits.join(' · '))));
}

/** Path of the selected element from <html>, like the inspector's breadcrumb bar. */
function pickPath(p) {
  if (!p.path.length) return null;
  const crumbs = h('nav', { class: 'crumbs', 'aria-label': 'Đường dẫn phần tử' });
  let cur = null;
  p.path.forEach((e, i) => {
    const b = h('button', { type: 'button', class: `crumb${i === p.depth ? ' cur' : i > p.depth ? ' below' : ''}`, title: `${elLabel(e)} · ${e.w}×${e.h}` }, elNode(e));
    b.addEventListener('click', () => setDepth(i));
    b.addEventListener('mouseenter', () => highlight(i));
    b.addEventListener('mouseleave', unhighlight);
    if (i === p.depth) cur = b;
    crumbs.append(b);
  });
  requestAnimationFrame(() => cur?.scrollIntoView({ block: 'nearest', inline: 'center' }));
  const up = h('button', { class: 'ibtn', type: 'button', title: 'Phần tử cha (mở rộng vùng chọn)', disabled: p.depth <= 0, onclick: () => setDepth(p.depth - 1) }, '↑');
  const down = h('button', { class: 'ibtn', type: 'button', title: 'Phần tử con (thu hẹp vùng chọn)', disabled: p.depth >= p.path.length - 1, onclick: () => setDepth(p.depth + 1) }, '↓');
  up.addEventListener('mouseenter', () => p.depth > 0 && highlight(p.depth - 1));
  down.addEventListener('mouseenter', () => p.depth < p.path.length - 1 && highlight(p.depth + 1));
  for (const b of [up, down]) b.addEventListener('mouseleave', unhighlight);
  return h('div', { class: 'pick-path' }, up, down, crumbs);
}

/** Download entry of the media source ("blob:" video) the picked video plays. */
function pickMse(m) {
  return (S.data.mse || []).find((s) => s.tracks?.length && s.src && s.src === m.src) || null;
}

/** The picked <video>/<audio> file and its other <source> files, as video list entries. */
function pickDirect(m) {
  const files = [{ url: m.src, label: '', type: '' }, ...m.sources.filter((x) => x.url !== m.src)];
  return files.map(({ url, label, type }) => {
    const net = (S.data.items || []).find((i) => i.url === url && MEDIA.has(i.kind));
    const kind = /\.m3u8(\?|#|$)/i.test(url) || /mpegurl/i.test(type) ? 'hls' : /\.mpd(\?|#|$)/i.test(url) || /dash/i.test(type) ? 'dash' : m.kind;
    // "dom" marks an entry the worker does not know: it is downloaded by its URL.
    const it = net ? { ...net, hidden: false } : { id: `pick:${url}`, kind, url, mime: type, referer: m.frameUrl || S.tab.url, size: 0, dom: {} };
    if (url === m.src && (it.kind === 'video' || it.kind === 'audio')) it.dom = { ...it.dom, w: m.w, h: m.h, duration: m.duration };
    if (label) it.pickLabel = label;
    return it;
  });
}

function pickYtCard(url, title) {
  const btn = h('button', { class: 'btn primary', type: 'button' }, `Tải ≤${S.settings.maxHeight || 1080}p`);
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      await send({ type: 'dl:helper', url, pageUrl: S.tab.url, maxHeight: S.settings.maxHeight, kind: 'page' });
      toast('Đã gửi cho yt-dlp. Xem tiến độ ở tab Tải xuống.');
    } catch (e) {
      toast(e.message, 'err');
    } finally {
      setTimeout(() => (btn.disabled = false), 1500);
    }
  });
  return h(
    'div',
    { class: 'card yt' },
    h('div', { class: 'card-row' }, h('div', { class: 'grow' }, h('div', { class: 'title' }, title), h('div', { class: 'sub', title: url }, url.replace(/^https?:\/\/(www\.)?/, ''))), btn),
  );
}

/** One line about a picked video: size, length, playback, where it is. */
function videoHead(m, i, n) {
  const bits = [n > 1 ? `${m.kind === 'audio' ? 'Audio' : 'Video'} ${i + 1}` : m.kind === 'audio' ? 'Audio' : 'Video'];
  if (m.w && m.h) bits.push(`${m.w}×${m.h}`);
  if (m.live) bits.push('trực tiếp');
  else if (m.duration) bits.push(formatDuration(m.duration));
  bits.push(!m.paused ? 'đang phát' : m.time > 0 ? `tạm dừng ở ${formatDuration(m.time)}` : 'chưa phát');
  if (m.under) bits.push('nằm dưới phần tử đã chọn');
  return h('div', { class: 'pick-mhead' }, bits.join(' · '));
}

/** Download entries of one picked video (m carries the frame of the pick). */
function pickVideoRows(m) {
  if (m.stream) return [notice('Video này phát trực tiếp từ camera hoặc cuộc gọi (WebRTC): không có file để tải.', 'warn')];
  const blob = m.blob || m.mseWorker;
  const rows = [];
  const notes = [];
  const soc = matchSocial(S.data.items, m);
  if (soc) rows.push(renderSocialItem(soc, false));
  if (blob) {
    const s = pickMse(m);
    if (s) rows.push(renderMseItem(s));
    if (!soc) {
      const streams = streamsFor(S.data.items, m);
      const players = (S.data.mse || []).filter((x) => x.tracks?.length && x.frameId === m.frameId).length;
      if (streams.length && players > 1) notes.push(notice('Trang có nhiều trình phát: luồng HLS/DASH bên dưới có thể thuộc video khác.', 'info'));
      rows.push(...streams.map((it) => renderVideoItem(it, m.thumb || m.poster)));
    }
  } else if (m.src) {
    rows.push(...pickDirect(m).map((it) => renderVideoItem(it)));
  }
  const link = pickLink(m);
  const viaYt = !!link && (blob || !!soc || !!S.data.yt);
  if (viaYt && helperOk()) rows.push(pickYtCard(link, 'Tải bằng yt-dlp từ liên kết của video'));
  if (!rows.length) {
    if (blob) notes.push(notice('Chưa bắt được dữ liệu của video này. Tải lại trang (F5), phát video vài giây rồi chọn lại.', 'info'));
    else notes.push(notice('Video chưa có nguồn phát. Hãy phát video rồi chọn lại.', 'info'));
    if (viaYt) notes.push(notice('Cài helper (yt-dlp) để tải video này từ liên kết của nó – xem Cài đặt.', 'warn'));
  }
  return [...notes, rows.length ? h('div', { class: 'list' }, ...rows) : null];
}

function imageEntry(u, alt) {
  return { url: u.url, w: u.w, h: u.h, alt, ext: (extFromUrl(u.url) || dataExt(u.url)).replace('jpeg', 'jpg'), hiUrl: S.settings.preferOriginalImages ? upgradeImageUrl(u.url) : null };
}

function renderPickImage(u, alt) {
  const im = imageEntry(u, alt);
  const where = u.url.startsWith('data:') ? 'ảnh nhúng trong trang' : hostOf(u.url);
  const sub = h('div', { class: 'sub', title: u.url });
  const paint = () => (sub.textContent = [im.w && im.h ? `${im.w}×${im.h}` : '', im.ext.toUpperCase(), where, im.hiUrl ? 'thử tải bản gốc lớn hơn' : ''].filter(Boolean).join(' · '));
  paint();
  const img = thumbImg(u.url);
  img.addEventListener('load', () => {
    if (!img.naturalWidth) return;
    im.w = img.naturalWidth;
    im.h = img.naturalHeight;
    paint();
  });
  const btn = h('button', { class: 'btn primary', type: 'button' }, 'Tải');
  btn.addEventListener('click', () => downloadImages([im]));
  const copyBtn = h('button', {
    class: 'ibtn',
    type: 'button',
    title: 'Copy URL',
    html: ICONS.copy,
    onclick: async () => {
      await navigator.clipboard.writeText(u.url);
      toast('Đã copy URL.');
    },
  });
  return h(
    'div',
    { class: 'item has-thumb' },
    h('div', { class: 'thumb-wrap wide' }, img),
    h('div', { class: 'meta' }, h('div', { class: 'title', title: u.url }, IMAGE_HOW[u.how] || 'Ảnh'), sub),
    h('div', { class: 'actions' }, btn, copyBtn),
  );
}

/** One picked image: every file the page gives for it (shown, srcset, data-*, link). */
function pickImageRows(m) {
  const rows = m.urls.map((u) => renderPickImage(u, m.alt));
  const link = pickLink(m);
  if (link && helperOk()) rows.push(pickYtCard(link, 'Ảnh này dẫn tới một video: tải video bằng yt-dlp'));
  const note = m.urls.length ? null : notice('Ảnh này không có địa chỉ tải được (ảnh vẽ bằng script hoặc dạng blob).', 'warn');
  return [note, rows.length ? h('div', { class: 'list' }, ...rows) : null];
}

/** Several picked images: a grid like the "Ảnh" tab, all selected at first. */
function pickImageGrid(images, key) {
  const seen = new Set();
  const ims = [];
  for (const m of images) {
    const u = m.urls.find((x) => x.how === 'srcset') || m.urls[0];
    if (!u || seen.has(u.url)) continue;
    seen.add(u.url);
    ims.push(imageEntry(u, m.alt));
  }
  if (S.pickSel.key !== key) S.pickSel = { key, urls: new Set(ims.map((i) => i.url)) };
  const sel = S.pickSel.urls;
  const dl = h('button', { class: 'btn primary', type: 'button' });
  const all = h('button', { class: 'link', type: 'button' });
  const sync = () => {
    dl.textContent = `Tải (${sel.size})`;
    dl.disabled = !sel.size;
    all.textContent = sel.size === ims.length ? 'Bỏ chọn' : 'Chọn tất cả';
  };
  const grid = h('div', { class: 'grid' });
  const tiles = ims.map((im) => {
    const dim = h('span', { class: 'dim' }, im.w && im.h ? `${im.w}×${im.h}` : '');
    const img = h('img', { src: im.url, loading: 'lazy', alt: im.alt || '', decoding: 'async' });
    img.addEventListener('load', () => {
      if (!img.naturalWidth) return;
      im.w = img.naturalWidth;
      im.h = img.naturalHeight;
      dim.textContent = `${im.w}×${im.h}`;
    });
    const tile = h(
      'div',
      { class: `tile${sel.has(im.url) ? ' sel' : ''}`, title: im.url },
      img,
      h('span', { class: 'check' }),
      h('button', {
        class: 'one',
        type: 'button',
        title: 'Tải ảnh này',
        html: ICONS.download,
        onclick: (e) => {
          e.stopPropagation();
          downloadImages([im]);
        },
      }),
      dim,
    );
    tile.addEventListener('click', () => {
      if (sel.has(im.url)) sel.delete(im.url);
      else sel.add(im.url);
      tile.classList.toggle('sel', sel.has(im.url));
      sync();
    });
    return tile;
  });
  grid.append(...tiles);
  all.addEventListener('click', () => {
    const on = sel.size !== ims.length;
    for (const im of ims) on ? sel.add(im.url) : sel.delete(im.url);
    tiles.forEach((t, i) => t.classList.toggle('sel', sel.has(ims[i].url)));
    sync();
  });
  dl.addEventListener('click', () => downloadImages(ims.filter((im) => sel.has(im.url))));
  sync();
  return [h('div', { class: 'img-toolbar pick-grid-bar' }, all, dl), grid];
}

function renderPick() {
  const body = $('#pickBody');
  const p = pickOf(S.data.pick);
  const can = /^(https?|file):/.test(S.tab?.url || '');
  $('#pickStart').disabled = !can;
  $('#pickStart .lbl').textContent = p ? 'Chọn phần tử khác' : 'Chọn phần tử trên trang';
  $('#pickClear').hidden = !p;
  if (!p) {
    body.replaceChildren(
      h(
        'div',
        { class: 'pick-intro' },
        h(
          'p',
          null,
          can
            ? 'Bấm "Chọn phần tử trên trang", rồi di chuột lên trang như công cụ chọn phần tử của DevTools và bấm vào phần tử muốn tải: một video, một ảnh, hay cả một khối (bài đăng, bộ ảnh). Tab này chỉ hiện media của phần tử đó.'
            : 'Đây là trang hệ thống của trình duyệt: không chọn được phần tử.',
        ),
        can ? h('p', { class: 'muted small' }, 'Phím ↑ chọn phần tử cha, ↓ quay lại. Video nằm dưới lớp phủ của trình phát vẫn được lấy. Esc để huỷ.') : null,
      ),
    );
    return;
  }
  const frame = { frameId: p.frameId, frameUrl: p.frameUrl };
  const videos = p.media.filter((m) => m.kind !== 'image').map((m) => ({ ...m, ...frame }));
  const images = p.media.filter((m) => m.kind === 'image').map((m) => ({ ...m, ...frame }));
  // A picked video's own frame is the freshest preview of its file.
  for (const m of videos) {
    if (!m.src || m.blob) continue;
    if (m.thumb) S.thumbs.set(m.src, m.thumb);
    else if (m.poster && !S.thumbs.has(m.src)) S.thumbs.set(m.src, m.poster);
  }
  const out = [pickHead(p), pickPath(p)];
  if (!p.media.length) out.push(notice('Phần tử này không chứa video hay ảnh. Bấm ↑ hoặc một phần tử cha trên thanh đường dẫn để mở rộng vùng chọn.', 'info'));
  if (videos.length) {
    out.push(h('div', { class: 'sec-head' }, h('h2', null, `Video (${videos.length})`)));
    videos.forEach((m, i) => out.push(h('div', { class: 'pick-group' }, videoHead(m, i, videos.length), ...pickVideoRows(m).filter(Boolean))));
  }
  if (images.length) {
    out.push(h('div', { class: 'sec-head' }, h('h2', null, `Ảnh (${images.length})`)));
    out.push(...(images.length === 1 ? pickImageRows(images[0]) : pickImageGrid(images, `${p.at}:${p.depth}`)).filter(Boolean));
  }
  body.replaceChildren(...out.filter(Boolean));
}

// ================================================================ YouTube video card
/** Asks the worker for the qualities of the tab's YouTube video (cached there). */
async function loadYtVideo(force = false) {
  const id = ytVideoId(S.tab?.url || '');
  if (!id || (S.ytv.loading && !force)) return;
  S.ytv = { ...S.ytv, id, loading: true, error: '', needHelper: false };
  renderYtVideo();
  try {
    const r = await chrome.runtime.sendMessage({ type: 'yt:info', url: S.tab.url, force });
    if (r?.needHelper) S.ytv = { ...S.ytv, needHelper: true, error: r.error };
    else if (r?.error) S.ytv.error = r.error;
    else S.ytv.info = r;
  } catch (e) {
    S.ytv.error = e.message;
  }
  S.ytv.loading = false;
  renderYtVideo();
}

const ytSize = (n) => (n > 0 ? `~${formatBytes(n)}` : '');

function renderYtVideo() {
  const box = $('#ytvCard');
  const id = ytVideoId(S.tab?.url || '');
  box.hidden = !id;
  if (!id) return box.replaceChildren();
  const v = S.ytv.id === id ? S.ytv.info : null;
  const title = v?.title || (S.tab.title || '').replace(/ - YouTube$/, '') || 'Video YouTube';
  const sub = v ? [v.channel, v.duration ? formatDuration(v.duration) : '', v.isLive ? 'đang phát trực tiếp' : ''].filter(Boolean).join(' · ') : 'YouTube';
  const head = h(
    'div',
    { class: 'ytv-head' },
    h('div', { class: 'thumb-wrap wide' }, thumbImg(ytThumb(id))),
    h('div', { class: 'meta' }, h('div', { class: 'title', title }, title), h('div', { class: 'sub' }, sub)),
  );
  const out = [head];
  if (S.ytv.needHelper) {
    out.push(notice(S.ytv.error, 'warn'), h('button', { class: 'btn', type: 'button', onclick: () => chrome.runtime.openOptionsPage() }, 'Mở Cài đặt'));
  } else if (S.ytv.error && !v) {
    out.push(notice(S.ytv.error, 'err'), h('button', { class: 'btn', type: 'button', onclick: () => loadYtVideo(true) }, 'Thử lại'));
  } else if (!v) {
    out.push(h('div', { class: 'ytv-wait' }, h('span', { class: 'spin' }), 'Đang lấy danh sách chất lượng… (vài giây)'));
  } else {
    const jobsOf = (key) => (S.data.jobs || []).find((j) => j.ytId === id && j.choiceKey === key && j.status === 'running');
    const row = (c) => {
      const j = jobsOf(c.key);
      const btn = h('button', { class: 'btn primary', type: 'button', disabled: !!j }, j ? `${Math.round((j.progress || 0) * 100)}%` : 'Tải');
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          await send({ type: 'yt:download', url: S.tab.url, key: c.key, tabId: S.tab.id });
          S.data.jobs = await send({ type: 'jobs:list' });
          renderJobs();
          renderYtVideo();
          toast(`Đang tải ${c.label}. Xem tiến độ ở tab Tải xuống.`);
        } catch (e) {
          toast(e.message, 'err');
          btn.disabled = false;
        }
      });
      return h('div', { class: 'ytv-row' }, h('b', null, c.label), h('span', { class: 'sub' }, c.detail), h('span', { class: 'sub ytv-size' }, ytSize(c.size)), btn);
    };
    const vids = v.choices.filter((c) => c.kind === 'video');
    const auds = v.choices.filter((c) => c.kind === 'audio');
    if (vids.length) out.push(h('div', { class: 'ytv-sec' }, 'Video'), ...vids.map(row));
    if (auds.length) out.push(h('div', { class: 'ytv-sec' }, 'Chỉ âm thanh'), ...auds.map(row));
    if (!vids.length && !auds.length) out.push(notice('yt-dlp không thấy định dạng nào tải được cho video này.', 'warn'));
  }
  box.replaceChildren(h('div', { class: 'card ytv' }, ...out));
}

// ================================================================ yt-dlp card
function renderYt() {
  const show = helperOk() && /^https?:/.test(S.tab.url || '') && !ytVideoId(S.tab.url || '');
  $('#ytCard').hidden = !show;
  if (show) $('#ytQuick').textContent = `Tải ≤${S.settings.maxHeight || 1080}p`;
}

async function ytQuick() {
  const b = $('#ytQuick');
  b.disabled = true;
  try {
    await send({ type: 'dl:helper', url: S.tab.url, pageUrl: S.tab.url, title: S.tab.title, maxHeight: S.settings.maxHeight, kind: 'page' });
    toast('Đã gửi cho yt-dlp. Xem tiến độ ở tab Tải xuống.');
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    setTimeout(() => (b.disabled = false), 1500);
  }
}

async function ytInfo() {
  const b = $('#ytInfo');
  const msg = $('#ytMsg');
  b.disabled = true;
  msg.textContent = 'yt-dlp đang đọc trang… (5–30 giây)';
  try {
    const info = await send({ type: 'helper:info', url: S.tab.url, pageUrl: S.tab.url });
    S.ytInfo = info;
    const sel = $('#ytFormats');
    sel.replaceChildren();
    const byHeight = new Map();
    for (const f of info.formats || []) {
      if (!f.height || f.vcodec === 'none') continue;
      const cur = byHeight.get(f.height);
      if (!cur || (f.filesize || 0) > (cur.filesize || 0)) byHeight.set(f.height, f);
    }
    const heights = [...byHeight.keys()].sort((a, b) => b - a);
    const max = S.settings.maxHeight || 1080;
    const def = heights.find((x) => x <= max);
    for (const ht of heights) {
      const f = byHeight.get(ht);
      const size = f.filesize ? ` · ~${formatBytes(f.filesize)}` : '';
      const codec = (f.vcodec || '').split('.')[0];
      sel.append(h('option', { value: String(ht), selected: ht === def }, `${ht}p${f.fps > 30 ? ` ${f.fps}fps` : ''} · ${codec}${size}`));
    }
    sel.append(h('option', { value: 'audio' }, 'Chỉ audio (m4a/opus)'));
    sel.hidden = false;
    $('#ytGo').hidden = false;
    msg.textContent = `${info.title || ''}${info.duration ? ` · ${formatDuration(info.duration)}` : ''}${info.extractor ? ` · ${info.extractor}` : ''}${info.isLive ? ' · LIVE' : ''}`;
  } catch (e) {
    msg.textContent = '';
    toast(`yt-dlp: ${e.message}`, 'err');
  } finally {
    b.disabled = false;
  }
}

async function ytGo() {
  const v = $('#ytFormats').value;
  const title = S.ytInfo?.title || S.tab.title;
  try {
    if (v === 'audio') await send({ type: 'dl:helper', url: S.tab.url, pageUrl: S.tab.url, title, format: 'ba/b', kind: 'audio' });
    else await send({ type: 'dl:helper', url: S.tab.url, pageUrl: S.tab.url, title, maxHeight: +v, kind: 'page' });
    toast('Đã gửi cho yt-dlp. Xem tiến độ ở tab Tải xuống.');
  } catch (e) {
    toast(e.message, 'err');
  }
}

// ================================================================ images
function imageEntries() {
  const map = new Map();
  for (const im of S.scan.images) map.set(im.url, { ...im });
  for (const it of S.data.items || []) if (it.kind === 'image' && !map.has(it.url)) map.set(it.url, { url: it.url, w: 0, h: 0, source: 'net' });
  const list = [...map.values()];
  for (const im of list) {
    const d = S.imgDims.get(im.url);
    if (d) {
      im.w = d.w;
      im.h = d.h;
    }
    im.ext = (extFromUrl(im.url) || '').replace('jpeg', 'jpg');
    im.hiUrl = S.settings.preferOriginalImages ? upgradeImageUrl(im.url) : null;
  }
  return list;
}

function passes(im) {
  const min = +$('#minSize').value || 0;
  if (im.w && im.h && (im.w < min || im.h < min)) return false;
  const type = $('#imgType').value;
  if (type && im.ext !== type) return false;
  return true;
}

function updateImageCounts() {
  const tiles = [...document.querySelectorAll('#imageGrid .tile')];
  const visible = tiles.filter((t) => !t.hidden);
  for (const t of tiles) if (t.hidden) S.selected.delete(t.dataset.url);
  const n = [...S.selected].length;
  $('#dlImages').textContent = `Tải (${n})`;
  $('#dlImages').disabled = !n;
  $('#imageCount').textContent = tiles.length ? `${visible.length}${visible.length !== tiles.length ? `/${tiles.length}` : ''}` : '';
  $('#imageEmpty').hidden = !!visible.length || !S.scan.done;
}

async function renderImages(force = false) {
  const list = imageEntries();
  const key = `${list.length}|${$('#minSize').value}|${$('#imgType').value}`;
  if (!force && key === S.lastImageKey) return;
  S.lastImageKey = key;
  await S.refererReady;
  const grid = $('#imageGrid');
  const shown = list.filter(passes).slice(0, MAX_TILES);
  grid.replaceChildren(
    ...shown.map((im) => {
      const dim = h('span', { class: 'dim' }, im.w && im.h ? `${im.w}×${im.h}` : '');
      const img = h('img', { src: im.url, loading: 'lazy', alt: im.alt || '', decoding: 'async' });
      const tile = h(
        'div',
        { class: `tile${S.selected.has(im.url) ? ' sel' : ''}`, title: im.url },
        img,
        h('span', { class: 'check' }),
        im.hiUrl ? h('span', { class: 'hi', title: 'Có thể có bản gốc lớn hơn – PMT sẽ thử tải bản gốc' }, 'HD') : null,
        h('button', {
          class: 'one',
          type: 'button',
          title: 'Tải ảnh này',
          html: ICONS.download,
          onclick: (e) => {
            e.stopPropagation();
            downloadImages([im]);
          },
        }),
        dim,
      );
      tile.dataset.url = im.url;
      img.addEventListener('load', () => {
        const w = img.naturalWidth;
        const hh = img.naturalHeight;
        if (w && hh) {
          S.imgDims.set(im.url, { w, h: hh });
          im.w = w;
          im.h = hh;
          dim.textContent = `${w}×${hh}`;
          if (!passes(im)) tile.hidden = true;
          updateImageCounts();
        }
      });
      tile.addEventListener('click', () => {
        if (S.selected.has(im.url)) S.selected.delete(im.url);
        else S.selected.add(im.url);
        tile.classList.toggle('sel');
        updateImageCounts();
      });
      return tile;
    }),
  );
  if (list.length > MAX_TILES) grid.append(h('p', { class: 'empty', style: 'grid-column:1/-1' }, `Hiển thị ${MAX_TILES}/${list.length} ảnh. Tăng "Tối thiểu" để lọc bớt.`));
  updateImageCounts();
}

const dataExt = (url) => (/^data:image\/([\w.+-]+)/i.exec(url)?.[1] || '').toLowerCase().replace('svg+xml', 'svg');

function probeImage(url, min) {
  return new Promise((res) => {
    const img = new Image();
    const t = setTimeout(() => res(false), 6000);
    img.onload = () => {
      clearTimeout(t);
      res(img.naturalWidth * img.naturalHeight > min);
    };
    img.onerror = () => {
      clearTimeout(t);
      res(false);
    };
    img.src = url;
  });
}

async function downloadImages(list) {
  if (!list.length) return;
  const btn = $('#dlImages');
  btn.disabled = true;
  try {
    const images = await mapLimit(list, 6, async (im) => {
      let url = im.url;
      if (im.hiUrl && (await probeImage(im.hiUrl, (im.w || 0) * (im.h || 0)))) url = im.hiUrl;
      const ext = (extFromUrl(url) || dataExt(url) || 'jpg').replace('jpeg', 'jpg');
      const name = baseNameFromUrl(url) || sanitizeFilename(im.alt || '', 60) || 'image';
      return { url, name, ext };
    });
    await send({ type: 'dl:images', images, referer: S.tab.url });
    toast(`Đã thêm ${images.length} ảnh vào danh sách Tải xuống.`);
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    updateImageCounts();
  }
}

// ================================================================ jobs
const STATUS = { running: 'Đang tải', done: 'Xong', error: 'Lỗi', canceled: 'Đã huỷ' };

function jobText(j) {
  if (j.status === 'running') {
    const bits = [];
    if (j.stage) bits.push(j.stage);
    if (j.type === 'batch') bits.push(`${j.done || 0}/${j.total} ảnh`);
    else if (j.progress != null && j.progress > 0) bits.push(`${Math.round(j.progress * 100)}%`);
    if (j.speed) bits.push(j.speed);
    if (j.eta) bits.push(`còn ${j.eta}`);
    return bits.join(' · ') || STATUS.running;
  }
  if (j.status === 'done') {
    const file = (j.file || '').split(/[\\/]/).pop();
    return [j.type === 'batch' ? `Xong ${j.done}/${j.total}${j.failed ? ` (${j.failed} lỗi)` : ''}` : 'Xong', file, j.note].filter(Boolean).join(' · ');
  }
  if (j.status === 'error') return `Lỗi: ${j.error || 'không rõ'}`;
  return STATUS[j.status] || j.status;
}

function renderJobs() {
  const jobs = S.data.jobs || [];
  const running = jobs.filter((j) => j.status === 'running').length;
  $('#jobCount').textContent = running || '';
  $('#jobEmpty').hidden = jobs.length > 0;
  $('#jobList').replaceChildren(
    ...jobs.map((j) => {
      const indet = j.status === 'running' && (j.progress == null || j.progress === 0) && j.type !== 'batch';
      const bar = j.status === 'running' ? h('div', { class: `bar${indet ? ' indet' : ''}` }, h('i', { style: indet ? '' : `transform:scaleX(${Math.min(1, Math.max(0, j.progress || 0)).toFixed(3)})` })) : null;
      const actions = [];
      if (j.status === 'running') {
        actions.push(h('button', { class: 'ibtn', type: 'button', title: 'Huỷ', html: ICONS.x, onclick: () => send({ type: 'job:cancel', jobId: j.id }).catch((e) => toast(e.message, 'err')) }));
      } else if (j.status === 'done' && (j.downloadId != null || j.file)) {
        actions.push(h('button', { class: 'ibtn', type: 'button', title: 'Mở thư mục chứa file', html: ICONS.folder, onclick: () => send({ type: 'job:open', jobId: j.id }).catch((e) => toast(e.message, 'err')) }));
      }
      const row = h(
        'div',
        { class: 'job' },
        h('div', { class: 'job-top' }, h('div', { class: 'title', title: j.title }, j.title || '(không tên)'), ...actions),
        bar,
        h('div', { class: `sub wrap st-${j.status}` }, jobText(j)),
      );
      row.dataset.job = j.id;
      return row;
    }),
  );
  syncGrabRows();
}

async function pollDownloads() {
  for (const j of S.data.jobs || []) {
    if (j.status !== 'running' || j.downloadId == null || j.type === 'batch') continue;
    const [d] = await chrome.downloads.search({ id: j.downloadId }).catch(() => []);
    if (!d || !d.totalBytes) continue;
    const row = document.querySelector(`.job[data-job="${CSS.escape(j.id)}"]`);
    if (!row) continue;
    const bar = row.querySelector('.bar');
    if (bar) {
      bar.classList.remove('indet');
      bar.firstChild.style.transform = `scaleX(${Math.min(1, d.bytesReceived / d.totalBytes).toFixed(3)})`;
    }
    row.querySelector('.sub').textContent = `${formatBytes(d.bytesReceived)} / ${formatBytes(d.totalBytes)}`;
  }
}

// ================================================================ tools
async function renderColors() {
  const { colorHistory = [] } = await chrome.storage.local.get('colorHistory');
  $('#colors').replaceChildren(
    ...colorHistory.map((c) =>
      h('button', {
        class: 'swatch',
        type: 'button',
        title: c,
        style: `background:${/^#[0-9a-f]{3,8}$/i.test(c) ? c : 'transparent'}`,
        onclick: async () => {
          await navigator.clipboard.writeText(c);
          toast(`Đã copy ${c}`);
        },
      }),
    ),
  );
  if (!colorHistory.length) $('#colors').append(h('span', { class: 'muted small' }, 'Chưa có màu nào.'));
}

function bindTools() {
  for (const b of document.querySelectorAll('[data-shot]')) {
    b.addEventListener('click', async () => {
      const mode = b.dataset.shot;
      if (mode === 'visible') {
        try {
          await send({ type: 'tool:shot', tabId: S.tab.id, mode });
          toast('Đã lưu ảnh chụp.');
        } catch (e) {
          toast(e.message, 'err');
        }
        return;
      }
      chrome.runtime.sendMessage({ type: 'tool:shot', tabId: S.tab.id, mode }).catch(() => {});
      setTimeout(() => window.close(), 60);
    });
  }
  $('#toolPicker').addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'tool:picker', tabId: S.tab.id }).catch(() => {});
    setTimeout(() => window.close(), 60);
  });
  $('#clearColors').addEventListener('click', async () => {
    await chrome.storage.local.set({ colorHistory: [] });
    renderColors();
  });
}

// ================================================================ settings tab
let savedTimer = null;
function flashSaved() {
  $('#setSaved').hidden = false;
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => ($('#setSaved').hidden = true), 1500);
}

let settingsMounted = false;
async function mountSettings() {
  if (settingsMounted) return;
  settingsMounted = true;
  mountSaveLocation($('#saveLocation'), { inPopup: true, onSaved: flashSaved });
  const sel = $('#setMaxHeight');
  sel.value = String((await getSettings()).maxHeight || 1080);
  sel.addEventListener('change', async () => {
    await setSettings({ maxHeight: Number(sel.value) || 1080 });
    flashSaved();
  });
  $('#allSettings').addEventListener('click', () => chrome.runtime.openOptionsPage());
}

// ================================================================ tabs & init
function switchTab(name) {
  for (const b of document.querySelectorAll('.tabs [data-tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === name));
  for (const p of document.querySelectorAll('.panel')) p.hidden = p.id !== `tab-${name}`;
  if (name === 'settings') mountSettings();
}

/** Media tab: "Video", "Ảnh" or "Chỉ định" sub-tab. The choice is remembered for the next opening. */
function switchSub(name, remember = true) {
  for (const b of document.querySelectorAll('.subtabs [data-sub]')) {
    const on = b.dataset.sub === name;
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
  }
  $('#sub-video').hidden = name !== 'video';
  $('#sub-images').hidden = name !== 'images';
  $('#sub-pick').hidden = name !== 'pick';
  if (name === 'pick' && S.tab) renderPick();
  if (remember) chrome.storage.local.set({ popupMediaSub: name }).catch(() => {});
}

function bindSubTabs() {
  const btns = [...document.querySelectorAll('.subtabs [data-sub]')];
  for (const b of btns) {
    b.addEventListener('click', () => switchSub(b.dataset.sub));
    b.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      const next = btns[(btns.indexOf(b) + (e.key === 'ArrowRight' ? 1 : btns.length - 1)) % btns.length];
      switchSub(next.dataset.sub);
      next.focus();
    });
  }
}

/** After the folder picker closed the popup, the next opening shows the settings tab once. */
async function returnTab() {
  const { popupOpenTab: t } = await chrome.storage.session.get('popupOpenTab').catch(() => ({}));
  if (!t) return;
  await chrome.storage.session.remove('popupOpenTab').catch(() => {});
  if (Date.now() - t.at < 15 * 60e3) switchTab(t.tab);
}

async function init() {
  $('#openOptions').innerHTML = ICONS.gear;
  for (const el of document.querySelectorAll('[data-icon]')) el.innerHTML = ICONS[el.dataset.icon] || '';
  for (const b of document.querySelectorAll('.tabs [data-tab]')) b.addEventListener('click', () => switchTab(b.dataset.tab));
  $('#openOptions').addEventListener('click', () => switchTab('settings'));
  bindSubTabs();
  const { popupMediaSub } = await chrome.storage.local.get('popupMediaSub').catch(() => ({}));
  switchSub(['images', 'pick'].includes(popupMediaSub) ? popupMediaSub : 'video', false);
  await returnTab();

  // popup.html?tabId=123 opens the popup for a given tab in a normal tab (debugging).
  const forced = Number(new URLSearchParams(location.search).get('tabId'));
  if (forced) S.tab = await chrome.tabs.get(forced).catch(() => null);
  else [S.tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!S.tab) return;
  if (forced) document.body.style.margin = '0 auto';
  $('#host').textContent = hostOf(S.tab.url || '') || S.tab.title || '';

  if (/^https?:/.test(S.tab.url || '')) {
    const port = chrome.runtime.connect({ name: 'popup' });
    S.refererReady = new Promise((res) => {
      port.onMessage.addListener((m) => m?.type === 'ready' && res());
      setTimeout(res, 700);
    });
    port.postMessage({ type: 'hello', pageUrl: S.tab.url });
  }

  await refreshData();
  if (S.data.pick?.fresh) {
    // Just picked on the page: show what it can be downloaded as.
    switchTab('media');
    switchSub('pick', false);
    send({ type: 'pick:seen', tabId: S.tab.id }).catch(() => {});
  }
  $('#minSize').value = S.settings.minImageSize ?? 120;
  renderHelper();
  renderNotices();
  renderVideos();
  renderYt();
  renderJobs();
  renderColors();
  bindTools();
  loadYtVideo();

  $('#helperChip').addEventListener('click', async () => {
    S.helper = await send({ type: 'helper:recheck' }).catch(() => ({ ok: false }));
    renderHelper();
    renderYt();
    renderNotices();
    renderVideos();
    if (!helperOk()) chrome.runtime.openOptionsPage();
  });
  $('#rescan').addEventListener('click', async () => {
    $('#rescan').disabled = true;
    await refreshData();
    await scanPage();
    renderNotices();
    renderVideos();
    await renderImages(true);
    $('#rescan').disabled = false;
  });
  $('#pickStart').addEventListener('click', startPick);
  $('#pickClear').addEventListener('click', clearPick);
  $('#ytQuick').addEventListener('click', ytQuick);
  $('#ytInfo').addEventListener('click', ytInfo);
  $('#ytGo').addEventListener('click', ytGo);
  $('#minSize').addEventListener('change', () => {
    setSettings({ minImageSize: +$('#minSize').value || 0 });
    renderImages(true);
  });
  $('#imgType').addEventListener('change', () => renderImages(true));
  $('#selectAll').addEventListener('click', () => {
    const tiles = [...document.querySelectorAll('#imageGrid .tile')].filter((t) => !t.hidden);
    const all = tiles.every((t) => S.selected.has(t.dataset.url));
    for (const t of tiles) {
      if (all) S.selected.delete(t.dataset.url);
      else S.selected.add(t.dataset.url);
      t.classList.toggle('sel', !all);
    }
    $('#selectAll').textContent = all ? 'Chọn tất cả' : 'Bỏ chọn';
    updateImageCounts();
  });
  $('#dlImages').addEventListener('click', () => {
    const map = new Map(imageEntries().map((i) => [i.url, i]));
    downloadImages([...S.selected].map((u) => map.get(u)).filter(Boolean));
  });
  $('#clearJobs').addEventListener('click', async () => {
    await send({ type: 'jobs:clear' });
    S.data.jobs = await send({ type: 'jobs:list' });
    renderJobs();
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'jobs-updated') {
      send({ type: 'jobs:list' })
        .then((jobs) => {
          S.data.jobs = jobs;
          renderJobs();
          if (S.ytv.info) renderYtVideo();
        })
        .catch(() => {});
    } else if (msg?.type === 'helper-updated' && msg.helper) {
      // The worker checked the helper in the background: the status shown was the last known one.
      S.helper = msg.helper;
      renderHelper();
      renderYt();
      renderNotices();
      renderVideos();
    } else if (msg?.type === 'media-updated' && msg.tabId === S.tab.id) {
      refreshData().then(() => {
        renderNotices();
        renderVideos();
        renderImages();
      });
    }
  });
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === 'local' && ch.colorHistory) renderColors();
  });
  setInterval(pollDownloads, 1000);

  await scanPage();
  renderNotices();
  renderVideos();
  await renderImages(true);
}

init().catch((e) => toast(`Lỗi: ${e.message}`, 'err'));
