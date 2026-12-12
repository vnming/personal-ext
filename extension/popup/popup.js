// PMT popup: lists media found on the current tab, starts downloads, tools, job list.
import { formatBytes, formatDuration, hostOf, extFromUrl, extFromMime, baseNameFromUrl, mapLimit, sanitizeFilename } from '../lib/util.js';
import { upgradeImageUrl } from '../lib/imgup.js';
import { pickVariant } from '../lib/hls.js';
import { getSettings, setSettings } from '../lib/settings.js';
import { mountSaveLocation } from '../lib/save-ui.js';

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
  imgDims: new Map(),
  selected: new Set(),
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
      for (const vd of v.videos || []) if (!vids.has(vd.url)) vids.set(vd.url, vd);
      S.scan.blobVideos.push(...(v.blobVideos || []));
    }
    S.scan.images = [...imgs.values()];
    S.scan.videos = [...vids.values()];
  } catch (e) {
    S.scan.error = `Không quét được trang: ${e.message}`;
  }
  S.scan.done = true;
}

// ================================================================ header / notices
function renderHelper() {
  const chip = $('#helperChip');
  const ok = helperOk();
  chip.classList.toggle('ok', ok);
  chip.classList.toggle('bad', !ok);
  chip.querySelector('span').textContent = ok ? 'Helper' : 'Chưa có helper';
  chip.title = ok
    ? `Helper ${S.helper.version || ''}\nyt-dlp ${S.helper.ytdlp}\nffmpeg ${S.helper.ffmpeg || 'không có'}`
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
  if (S.data.yt && !helperOk()) {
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
  return baseNameFromUrl(it.url) || S.tab.title || 'media';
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
    const p = S.probe.get(it.url) || (it.dom?.w ? { w: it.dom.w, h: it.dom.h, d: it.dom.duration } : null);
    if (p?.h) parts.push(`${p.w}×${p.h}`);
    if (p?.d && Number.isFinite(p.d)) parts.push(formatDuration(p.d));
    if (it.size) parts.push(formatBytes(it.size));
  }
  parts.push(hostOf(it.url));
  return parts.filter(Boolean).join(' · ');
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

function renderVideoItem(it) {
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
  return h(
    'div',
    { class: 'item' },
    h('span', { class: `kind ${it.kind}` }, kindLabel(it)),
    h('div', { class: 'meta' }, h('div', { class: 'title', title: labelFor(it) }, labelFor(it)), sub, sel, extra),
    h('div', { class: 'actions' }, btn, copyBtn),
  );
}

function renderMseItem(s) {
  const bytes = s.tracks.reduce((a, t) => a + (t.bytes || 0), 0);
  const v = s.video;
  const kinds = s.tracks.map((t) => (t.kind === 'video' ? 'video' : t.kind === 'audio' ? 'audio' : 'track')).join(' + ');
  const info = [v?.w ? `${v.w}×${v.h}` : '', v?.duration ? formatDuration(v.duration) : '', kinds].filter(Boolean).join(' · ');
  const status = s.recording
    ? h('div', { class: 'sub' }, h('span', { class: 'rec' }, 'Đang ghi'), ` ${formatBytes(bytes) || '0 B'}${v?.duration ? ` · ${formatDuration(v.time)} / ${formatDuration(v.duration)}` : ''}`)
    : bytes
      ? h('div', { class: 'sub' }, `Đã ghi ${formatBytes(bytes)} – chưa lưu`)
      : h('div', { class: 'sub wrap' }, 'Bấm "Ghi từ đầu" (hoặc "Bắt đầu ghi" rồi phát video). Khi xong bấm "Lưu".');
  const cmd = async (c, extra = {}) => {
    try {
      await send({ type: 'mse:cmd', tabId: S.tab.id, frameId: s.frameId, msId: s.msId, cmd: c, ...extra });
      setTimeout(async () => {
        await refreshData();
        renderVideos();
      }, 900);
    } catch (e) {
      toast(e.message, 'err');
    }
  };
  const ctl = s.drm
    ? h('div', { class: 'sub warn' }, 'Luồng có DRM – PMT không ghi.')
    : h(
        'div',
        { class: 'mse-ctl' },
        h('button', { class: 'btn', type: 'button', onclick: () => cmd('restart') }, 'Ghi từ đầu'),
        s.recording
          ? h('button', { class: 'btn', type: 'button', onclick: () => cmd('stop') }, 'Dừng')
          : h('button', { class: 'btn', type: 'button', onclick: () => cmd('start') }, 'Bắt đầu ghi'),
        h('button', { class: 'btn primary', type: 'button', disabled: !bytes, onclick: () => cmd('save') }, 'Lưu'),
        h('button', { class: 'btn danger', type: 'button', disabled: !bytes, onclick: () => cmd('discard') }, 'Huỷ'),
        (() => {
          const sel = h('select', { title: 'Tốc độ phát (ghi nhanh hơn)', onchange: (e) => cmd('rate', { rate: +e.target.value }) });
          for (const r of [1, 1.5, 2, 4, 8, 16]) sel.append(h('option', { value: r, selected: (v?.rate || 1) === r }, `${r}x`));
          return sel;
        })(),
      );
  return h(
    'div',
    { class: 'item' },
    h('span', { class: 'kind mse' }, 'MSE'),
    h('div', { class: 'meta' }, h('div', { class: 'title' }, 'Luồng blob (MSE)'), h('div', { class: 'sub' }, info), status, s.warn ? h('div', { class: 'sub warn' }, s.warn) : null, ctl),
    h('div'),
  );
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
async function probeVideos(items) {
  const todo = items.filter((i) => (i.kind === 'video' || i.kind === 'audio') && !S.probe.has(i.url) && !(i.dom?.w > 0));
  if (!todo.length || probing) return;
  probing = true;
  for (const i of todo) S.probe.set(i.url, null);
  await S.refererReady;
  await mapLimit(todo.slice(0, 12), 3, async (it) => {
    const r = await new Promise((res) => {
      const v = document.createElement('video');
      v.preload = 'metadata';
      v.muted = true;
      const done = (x) => {
        clearTimeout(t);
        v.removeAttribute('src');
        v.load();
        res(x);
      };
      const t = setTimeout(() => done(null), 8000);
      v.onloadedmetadata = () => done({ w: v.videoWidth, h: v.videoHeight, d: v.duration });
      v.onerror = () => done(null);
      v.src = it.url;
    });
    if (r) {
      S.probe.set(it.url, r);
      renderVideos();
    }
  });
  probing = false;
}

function renderVideos() {
  const list = $('#videoList');
  const items = videoEntries();
  const soc = socialEntries();
  const mse = (S.data.mse || []).filter((s) => s.tracks?.length);
  // "Playing": the most recently played video, if it played in the last 90 seconds.
  const playingId = soc[0]?.active && Date.now() - soc[0].active < 90e3 ? soc[0].id : null;
  // On social sites the recorded stream is only a fallback: list it after the videos.
  const mseFirst = !soc.length;
  list.replaceChildren(
    ...(mseFirst ? mse.map(renderMseItem) : []),
    ...soc.slice(0, 60).map((it) => renderSocialItem(it, it.id === playingId)),
    ...items.map(renderVideoItem),
    ...(mseFirst ? [] : mse.map(renderMseItem)),
  );
  if (soc.length > 60) list.append(h('p', { class: 'empty' }, `Hiển thị 60/${soc.length} video mạng xã hội gần nhất.`));
  const n = items.length + mse.length + soc.length;
  $('#videoCount').textContent = n || '';
  $('#mediaCount').textContent = n || '';
  if (!n) {
    list.append(
      h('p', { class: 'empty' }, S.scan.done ? 'Chưa thấy video. Hãy phát video trên trang rồi bấm "Quét lại".' : 'Đang quét…'),
    );
  }
  probeVideos(items);
}

// ================================================================ yt-dlp card
function renderYt() {
  const show = helperOk() && /^https?:/.test(S.tab.url || '');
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
      const ext = (extFromUrl(url) || 'jpg').replace('jpeg', 'jpg');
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

/** Media tab: "Video" or "Ảnh" sub-tab. The choice is remembered for the next opening. */
function switchSub(name, remember = true) {
  for (const b of document.querySelectorAll('.subtabs [data-sub]')) {
    const on = b.dataset.sub === name;
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
  }
  $('#sub-video').hidden = name !== 'video';
  $('#sub-images').hidden = name !== 'images';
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
  switchSub(popupMediaSub === 'images' ? 'images' : 'video', false);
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
  $('#minSize').value = S.settings.minImageSize ?? 120;
  renderHelper();
  renderNotices();
  renderVideos();
  renderYt();
  renderJobs();
  renderColors();
  bindTools();

  $('#helperChip').addEventListener('click', async () => {
    S.helper = await send({ type: 'helper:recheck' }).catch(() => ({ ok: false }));
    renderHelper();
    renderYt();
    renderNotices();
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
        })
        .catch(() => {});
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
