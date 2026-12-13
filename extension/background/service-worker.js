// PMT service worker: media sniffer, message router, downloads, screenshots, tools.
import * as store from './store.js';
import { classify } from '../lib/detect.js';
import { parseM3U8, isFmp4 } from '../lib/hls.js';
import { parseMPDSummary } from '../lib/dash.js';
import { upgradeImageUrl } from '../lib/imgup.js';
import { platformOf } from '../lib/meta.js';
import { stripRangeParams, hostOf, uid, throttle, baseNameFromUrl, extFromUrl, hashId } from '../lib/util.js';
import { getSettings, setSettings } from '../lib/settings.js';
import { cleanPick } from '../lib/pick.js';
import { fetchText, sweepRules, addHeaderRule, removeRule } from './net.js';
import * as native from './native.js';
import * as jobs from './jobs.js';
import * as shot from './screenshot.js';
import * as social from './social.js';
import * as youtube from './youtube.js';

const MEDIA_KINDS = new Set(['video', 'audio', 'hls', 'dash', 'social']);

// =============================================================== sniffer
const referers = new Map(); // requestId -> Referer header
const FILTER = { urls: ['<all_urls>'], types: ['media', 'xmlhttprequest', 'other', 'object', 'image'] };

chrome.webRequest.onSendHeaders.addListener(
  (d) => {
    if (d.tabId < 0) return;
    const ref = d.requestHeaders?.find((h) => h.name.toLowerCase() === 'referer')?.value;
    if (!ref) return;
    referers.set(d.requestId, ref);
    if (referers.size > 3000) referers.delete(referers.keys().next().value);
  },
  FILTER,
  ['requestHeaders', 'extraHeaders'],
);

chrome.webRequest.onHeadersReceived.addListener(
  (d) => {
    const referer = referers.get(d.requestId);
    referers.delete(d.requestId);
    if (d.tabId < 0) return;
    const hdr = (n) => d.responseHeaders?.find((h) => h.name.toLowerCase() === n)?.value || '';
    const mime = hdr('content-type');
    let size = parseInt(hdr('content-length'), 10) || 0;
    const total = hdr('content-range').match(/\/(\d+)\s*$/);
    if (total) size = parseInt(total[1], 10);
    if (d.statusCode < 400 && d.type !== 'image' && d.type !== 'main_frame') {
      // Facebook / Instagram / Threads tracks: grouped per video instead of one item per file.
      if (/(?:fbcdn\.net|cdninstagram\.com)$/i.test(hostOf(d.url))) {
        onSocialNetwork(d.tabId, { url: d.url, mime, size, initiator: d.initiator, referer });
        if (/\.(?:mp4|m4a|m4v)(?:[?#]|$)/i.test(d.url)) return;
      }
    }
    const c = classify({ url: d.url, mime, size, type: d.type, status: d.statusCode });
    if (!c) return;
    addItem(d.tabId, {
      kind: c.kind,
      url: d.url,
      mime: mime.split(';')[0].trim(),
      size,
      referer: referer || (d.initiator && d.initiator !== 'null' ? `${d.initiator}/` : ''),
      frameId: d.frameId,
    });
  },
  FILTER,
  ['responseHeaders'],
);

chrome.webRequest.onErrorOccurred.addListener((d) => referers.delete(d.requestId), FILTER);

chrome.webRequest.onBeforeRequest.addListener(
  (d) => {
    if (d.tabId >= 0 && d.frameId === 0) store.clearTab(d.tabId).then(() => updateBadge(d.tabId));
  },
  { urls: ['<all_urls>'], types: ['main_frame'] },
);

chrome.tabs.onRemoved.addListener((tabId) => {
  store.clearTab(tabId);
  jobs.failTabGrabs(tabId, 'Tab đã đóng trước khi tải xong.');
});

const notifyPopup = throttle((tabId) => {
  chrome.runtime.sendMessage({ type: 'media-updated', tabId }).catch(() => {});
}, 400);

async function updateBadge(tabId) {
  try {
    const t = await store.getTab(tabId);
    const n = store.visibleCount(t);
    await chrome.action.setBadgeText({ tabId, text: n ? String(Math.min(n, 99)) : '' });
  } catch {}
}

async function onSocialNetwork(tabId, info) {
  const t = await store.getTab(tabId);
  const it = social.ingestNetwork(t, info);
  if (!it) return;
  store.persist(tabId);
  updateBadge(tabId);
  notifyPopup(tabId);
}

async function addItem(tabId, raw) {
  const t = await store.getTab(tabId);
  if (raw.kind === 'yt') {
    if (!t.yt) {
      t.yt = true;
      store.persist(tabId);
      notifyPopup(tabId);
    }
    return;
  }
  const url = raw.inlineText ? raw.url : stripRangeParams(raw.url);
  const id = store.itemId(url);
  const existing = t.items.get(id);
  if (existing) {
    if (raw.size > (existing.size || 0)) {
      existing.size = raw.size;
      store.persist(tabId);
    }
    return;
  }
  const item = {
    id,
    kind: raw.kind,
    url,
    mime: raw.mime || '',
    size: raw.size || 0,
    referer: raw.referer || '',
    frameId: raw.frameId ?? 0,
    ts: Date.now(),
    hidden: t.children.has(url) || ((raw.kind === 'video' || raw.kind === 'audio') && social.isSocialTrackPath(t, url)),
  };
  if (raw.inlineText) {
    item.inlineText = raw.inlineText;
    item.base = raw.base;
  }
  t.items.set(id, item);
  store.persist(tabId);
  if (MEDIA_KINDS.has(item.kind)) {
    updateBadge(tabId);
    notifyPopup(tabId);
  }
  if (item.kind === 'hls' || item.kind === 'dash') inspectPlaylist(tabId, item);
}

async function inspectPlaylist(tabId, item) {
  try {
    const text = item.inlineText || (await fetchText(item.url, { referer: item.referer }));
    const t = await store.getTab(tabId);
    if (item.kind === 'hls') {
      const pl = parseM3U8(text, item.base || item.url);
      if (pl.type === 'master') {
        item.hls = { type: 'master', variants: pl.variants, audios: pl.audios, drm: pl.drm };
        // The same master is often loaded twice under different URLs: show it once.
        item.sig = pl.variants.map((v) => v.url).sort().join('|');
        for (const other of t.items.values()) {
          if (other !== item && other.sig === item.sig && !other.hidden) {
            item.hidden = true;
            break;
          }
        }
        for (const u of [...pl.variants.map((v) => v.url), ...pl.audios.map((a) => a.url)]) {
          if (!u) continue;
          t.children.add(u);
          const child = t.items.get(store.itemId(u));
          if (child) child.hidden = true;
        }
      } else {
        item.hls = {
          type: 'media',
          duration: pl.duration,
          segments: pl.segments.length,
          encrypted: pl.encrypted,
          drm: pl.drm,
          live: !pl.endList,
          fmp4: isFmp4(pl),
        };
      }
    } else {
      item.dash = parseMPDSummary(text);
    }
    item.error = '';
  } catch (e) {
    item.error = String(e.message || e);
  }
  item.inspected = true;
  store.persist(tabId);
  updateBadge(tabId);
  notifyPopup(tabId);
}

// =============================================================== MSE receiver tokens
// Kept in storage.session: the service worker may restart while a long download runs.
const tokens = new Map(); // token -> expiresAt
const TOKEN_TTL = 6 * 3600e3;
let tokensLoaded = null;

async function loadTokens() {
  if (!tokensLoaded) {
    tokensLoaded = chrome.storage.session.get('rxTokens').then((r) => {
      for (const [k, v] of Object.entries(r.rxTokens || {})) if (!tokens.has(k)) tokens.set(k, v);
    });
  }
  await tokensLoaded;
}
function saveTokens() {
  const now = Date.now();
  for (const [k, v] of tokens) if (v <= now) tokens.delete(k);
  chrome.storage.session.set({ rxTokens: Object.fromEntries(tokens) }).catch(() => {});
}
async function issueToken() {
  await loadTokens();
  const token = uid(24);
  tokens.set(token, Date.now() + TOKEN_TTL);
  saveTokens();
  return token;
}
async function verifyToken(token) {
  await loadTokens();
  const exp = tokens.get(token);
  if (!exp || exp <= Date.now()) return false;
  tokens.set(token, Date.now() + TOKEN_TTL);
  saveTokens();
  return true;
}
/** True for the receiver frame with a valid token; throws for a receiver with a bad token. */
async function fromReceiverFrame(m, sender) {
  if (!sender.url?.startsWith(chrome.runtime.getURL('receiver/'))) return false;
  if (!(await verifyToken(m.token))) throw new Error('Token không hợp lệ');
  return true;
}

// =============================================================== message router
const HANDLERS = {
  async 'popup:get'({ tabId }) {
    await jobs.sweepGrabs();
    // The helper status is the last known one: a check starts the helper (seconds), the
    // popup gets "helper-updated" when it changes.
    const [t, helper, settings, jobList] = await Promise.all([store.getTab(tabId), native.current(), getSettings(), jobs.listJobs()]);
    return {
      items: [...t.items.values()].map(({ inlineText, ...rest }) => ({ ...rest, inline: !!inlineText })),
      mse: [...t.mse.values()],
      drm: t.drm,
      yt: t.yt,
      pick: t.pick,
      helper: helper || { ok: false, pending: true, error: '' },
      settings,
      jobs: jobList,
    };
  },
  async 'helper:recheck'() {
    return native.ping(true);
  },
  async 'helper:status'() {
    return native.ping();
  },
  async 'jobs:list'() {
    return jobs.listJobs();
  },
  async 'jobs:clear'() {
    await jobs.clearFinished();
  },
  async 'job:cancel'({ jobId }) {
    await jobs.cancelJob(jobId);
  },
  async 'job:open'({ jobId }) {
    await jobs.openJob(jobId);
  },

  // ---- save location ("Vị trí lưu")
  async 'save:info'() {
    const [s, { downloadsRoot = '' }, known] = await Promise.all([getSettings(), chrome.storage.local.get('downloadsRoot'), native.current()]);
    const helper = known || (await native.ping());
    // defaultDir: the user's Downloads folder, where mode 'folder' saves when no folder is set.
    const defaultDir = (helper.ok && helper.defaultOutDir) || '';
    return { saveMode: s.saveMode, saveDir: s.saveDir, defaultDir, downloadsRoot, helper: { ok: !!helper.ok, version: helper.version || '', error: helper.error || '' } };
  },
  async 'save:pick'() {
    // The system dialog takes focus and the popup closes: the choice is saved here.
    const s = await getSettings();
    const { downloadsRoot = '' } = await chrome.storage.local.get('downloadsRoot');
    let r;
    try {
      r = await native.request('pick-folder', { start: (await jobs.saveFolder(s)) || downloadsRoot }, 15 * 60e3);
    } catch (e) {
      throw new Error(/không hỗ trợ/i.test(e.message) ? 'Helper cũ: chạy lại helper\\install.cmd rồi thử lại.' : e.message);
    }
    if (!r?.path) return { canceled: true };
    await setSettings({ saveMode: 'folder', saveDir: r.path });
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab?.id && /^https?:/.test(tab.url || '')) shot.flash(tab.id, `PMT: file sẽ lưu vào ${r.path}`).catch(() => {});
    return { path: r.path };
  },
  async 'save:setDir'({ dir }) {
    // Empty: back to the default folder (the user's Downloads folder).
    if (!String(dir || '').trim()) {
      await setSettings({ saveMode: 'folder', saveDir: '' });
      const st = await native.current();
      return { path: (st?.ok && st.defaultOutDir) || '', reset: true };
    }
    const r = await native.request('check-dir', { dir: String(dir) }, 15000);
    await setSettings({ saveMode: 'folder', saveDir: r.path });
    return { path: r.path };
  },
  async 'save:browserSettings'() {
    const edge = / Edg\//.test(navigator.userAgent);
    await chrome.tabs.create({ url: edge ? 'edge://settings/downloads' : 'chrome://settings/downloads' });
  },

  async 'dl:direct'(m) {
    return { jobId: await jobs.downloadUrl(m) };
  },
  async 'dl:images'(m) {
    return { jobId: await jobs.downloadImages(m) };
  },
  async 'dl:hls'({ tabId, itemId, playlistUrl, audioUrl, referer, title, maxHeight }) {
    if (itemId != null && !playlistUrl) {
      const t = await store.getTab(tabId);
      const it = t.items.get(itemId);
      if (it?.inlineText) throw new Error('Playlist nội tuyến: chưa hỗ trợ tải.');
      playlistUrl = it?.url;
    }
    if (!playlistUrl) throw new Error('Không tìm thấy playlist.');
    const id = await jobs.downloadHlsInBrowser({ playlistUrl, referer, title, maxHeight });
    if (audioUrl) await jobs.downloadHlsInBrowser({ playlistUrl: audioUrl, referer, title: `${title} (audio)`, kind: 'audio' });
    return { jobId: id };
  },
  async 'dl:mux'(m) {
    if (!/^https?:/.test(m.videoUrl || '') || !/^https?:/.test(m.audioUrl || '')) throw new Error('Thiếu URL video hoặc audio.');
    return { jobId: await jobs.muxDash(m) };
  },
  async 'dl:helper'(m) {
    return { jobId: await jobs.downloadViaHelper(m) };
  },
  async 'helper:info'(m) {
    return jobs.helperInfo(m);
  },

  // ---- YouTube: qualities of a video and downloads of one (popup card, button on the page)
  async 'yt:info'({ url, force }) {
    return youtube.info(url, { force: !!force });
  },
  async 'yt:download'({ url, key, tabId }, sender) {
    // The popup names the YouTube tab; the button on the page is in that tab.
    return youtube.download({ url, key, tabId: tabId ?? sender.tab?.id ?? null });
  },
  async 'open:options'() {
    await chrome.runtime.openOptionsPage();
  },

  async 'dl:grab'({ tabId, frameId, msId }) {
    const tab = await chrome.tabs.get(tabId);
    return { jobId: await jobs.startGrab({ tabId, frameId: frameId || 0, msId, title: tab.title || '', pageUrl: tab.url || '' }) };
  },

  async 'tool:shot'({ tabId, mode }) {
    const tab = await chrome.tabs.get(tabId);
    if (mode === 'visible') await shot.captureVisible(tab);
    else if (mode === 'region') await shot.startRegion(tab);
    else await shot.captureFull(tab);
  },
  async 'tool:picker'({ tabId }) {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content/picker.js'] });
  },

  // ---- "Chỉ định" tab: pick one media on the page
  async 'pick:start'({ tabId }) {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['content/media-pick.js'] });
  },
  async 'pick:done'(m, sender) {
    if (!sender.tab || !m.info) return;
    const tab = sender.tab;
    const t = await store.getTab(tab.id);
    t.pick = { ...cleanPick(m.info), frameId: sender.frameId || 0, frameUrl: sender.url || '', at: Date.now(), fresh: true };
    store.persist(tab.id);
    chrome.tabs.sendMessage(tab.id, { type: 'pick:stop' }).catch(() => {});
    try {
      await chrome.action.openPopup({ windowId: tab.windowId });
    } catch {
      // Older browsers open the popup only on a click of the toolbar button.
      await shot.flash(tab.id, 'PMT: đã chọn. Mở PMT (Alt+Shift+M) để xem cách tải media này.');
    }
  },
  async 'pick:cancel'(m, sender) {
    if (sender.tab) chrome.tabs.sendMessage(sender.tab.id, { type: 'pick:stop' }).catch(() => {});
  },
  async 'pick:seen'({ tabId }) {
    const t = await store.getTab(tabId);
    if (t.pick?.fresh) {
      t.pick.fresh = false;
      store.persist(tabId);
    }
  },
  async 'pick:depth'({ tabId, depth }) {
    // Moves the selection to another element of its path (parent / child), in the page.
    const t = await store.getTab(tabId);
    if (!t.pick) throw new Error('Chưa chọn phần tử nào.');
    const r = await chrome.tabs.sendMessage(tabId, { type: 'pick:collect', depth }, { frameId: t.pick.frameId }).catch(() => null);
    if (!r?.info) throw new Error(r?.error || 'Trang đã thay đổi. Hãy chọn lại phần tử.');
    const { frameId, frameUrl, at } = t.pick;
    t.pick = { ...cleanPick(r.info), frameId, frameUrl, at, fresh: false };
    store.persist(tabId);
    return t.pick;
  },
  async 'pick:highlight'({ tabId, depth, off }) {
    const t = await store.getTab(tabId);
    if (!t.pick) return;
    const msg = off ? { type: 'pick:unhighlight' } : { type: 'pick:highlight', depth };
    chrome.tabs.sendMessage(tabId, msg, { frameId: t.pick.frameId }).catch(() => {});
  },
  async 'pick:clear'({ tabId }) {
    const t = await store.getTab(tabId);
    t.pick = null;
    store.persist(tabId);
  },

  // ---- from content scripts
  async 'page:url'(m, sender) {
    if (!sender.tab || !/^https?:/.test(m.url || '')) return;
    await addItem(sender.tab.id, { kind: m.kind, url: m.url, referer: sender.url, frameId: sender.frameId });
  },
  async 'page:playlist'(m, sender) {
    if (!sender.tab || !m.text || m.text.length > 400000) return;
    const url = `${m.base || sender.url}#pmt-inline-${hashId(m.text)}`;
    await addItem(sender.tab.id, { kind: m.kind, url, inlineText: m.text, base: m.base || sender.url, referer: sender.url, frameId: sender.frameId });
  },
  async 'page:social'(m, sender) {
    if (!sender.tab || !Array.isArray(m.records)) return;
    const tabId = sender.tab.id;
    const t = await store.getTab(tabId);
    let host = '';
    try {
      host = new URL(sender.url).hostname;
    } catch {}
    const platform = platformOf(host) || String(m.platform || '');
    let n = 0;
    for (const rec of m.records.slice(0, 40)) {
      if (!rec || typeof rec !== 'object') continue;
      if (await social.ingestRecord(t, rec, platform, sender.tab.url || sender.url).catch(() => null)) n++;
    }
    if (!n) return;
    store.persist(tabId);
    updateBadge(tabId);
    notifyPopup(tabId);
  },
  async 'page:mse'(m, sender) {
    if (!sender.tab) return;
    const tabId = sender.tab.id;
    const t = await store.getTab(tabId);
    const prefix = `${sender.frameId}:`;
    for (const k of [...t.mse.keys()]) if (k.startsWith(prefix)) t.mse.delete(k);
    for (const s of m.sessions || []) {
      if (!s.tracks?.length) continue;
      const key = prefix + s.id;
      t.mse.set(key, { ...s, key, msId: s.id, frameId: sender.frameId });
    }
    store.persist(tabId);
    updateBadge(tabId);
    notifyPopup(tabId);
  },
  async 'page:drm'(m, sender) {
    if (!sender.tab) return;
    const t = await store.getTab(sender.tab.id);
    if (t.drm === (m.keySystem || 'DRM')) return;
    t.drm = m.keySystem || 'DRM';
    store.persist(sender.tab.id);
    notifyPopup(sender.tab.id);
  },
  async 'mse:token'(m, sender) {
    if (!sender.tab) throw new Error('forbidden');
    return { token: await issueToken() };
  },
  async 'mse:register'(m, sender) {
    const fromReceiver = await fromReceiverFrame(m, sender);
    if (!fromReceiver && !sender.tab) throw new Error('forbidden');
    const job = m.jobId && (await jobs.listJobs()).find((j) => j.id === m.jobId);
    // A page may only take over a download that PMT started in that same tab.
    if (m.jobId && (!job || (!fromReceiver && job.tabId !== sender.tab.id))) throw new Error('forbidden');
    await jobs.registerMseSession(m);
  },
  async 'page:grab'(m, sender) {
    if (!sender.tab) return;
    await jobs.onGrabEvent(m, sender.tab.id);
  },
  async 'grab:file'(m, sender) {
    if (!(await fromReceiverFrame(m, sender))) throw new Error('forbidden');
    return jobs.grabFile(m);
  },
  async 'grab:download'(m, sender) {
    if (!(await fromReceiverFrame(m, sender))) throw new Error('forbidden');
    await jobs.grabDownload(m);
  },
  async 'grab:failed'(m, sender) {
    if (!(await fromReceiverFrame(m, sender))) throw new Error('forbidden');
    await jobs.grabFailed(m);
  },
  async 'mse:verify'({ token }) {
    return { ok: await verifyToken(token) };
  },
  async 'region:selected'({ rect, dpr }, sender) {
    if (!sender.tab) return;
    await shot.finishRegion(sender.tab, rect, dpr);
  },

  // ---- from the offscreen document
  async 'off:progress'(m) {
    await jobs.onOffscreenEvent(m);
  },
  async 'off:done'(m) {
    await jobs.onOffscreenEvent(m);
  },
  async 'off:error'(m) {
    await jobs.onOffscreenEvent(m);
  },
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target === 'offscreen' || sender.id !== chrome.runtime.id) return false;
  const handler = HANDLERS[msg.type];
  if (!handler) return false;
  Promise.resolve()
    .then(() => handler(msg, sender))
    .then(
      (r) => sendResponse(r ?? { ok: true }),
      (e) => sendResponse({ error: String(e?.message || e) }),
    );
  return true;
});

// Popup keeps a port open; while it is open, its own requests (thumbnails, metadata
// probes) carry the page Referer so hotlink-protected media still loads.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'popup' || port.sender?.id !== chrome.runtime.id) return;
  let ruleId = null;
  port.onMessage.addListener(async (m) => {
    if (m?.type !== 'hello' || ruleId) return;
    ruleId = await addHeaderRule({ referer: m.pageUrl, extensionOnly: true, priority: 1, origin: false, ttl: 30 * 60e3 }).catch(() => null);
    try {
      port.postMessage({ type: 'ready' });
    } catch {}
  });
  port.onDisconnect.addListener(() => removeRule(ruleId));
});

// =============================================================== downloads / helper events
chrome.downloads.onChanged.addListener((delta) => {
  jobs.onDownloadChanged(delta).catch((e) => console.warn('[PMT] onChanged', e));
});
native.onStatus((helper) => {
  chrome.runtime.sendMessage({ type: 'helper-updated', helper }).catch(() => {});
});
native.onHelperEvent((msg) => {
  jobs.onHelperEvent(msg).catch((e) => console.warn('[PMT] helper event', e));
});

// =============================================================== commands & context menus
chrome.commands.onCommand.addListener(async (cmd, tab) => {
  if (!tab?.id) [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  try {
    if (cmd === 'screenshot-full') await shot.captureFull(tab);
    else if (cmd === 'screenshot-region') await shot.startRegion(tab);
    else if (cmd === 'inspector') await HANDLERS['tool:picker']({ tabId: tab.id });
  } catch (e) {
    console.warn('[PMT] command failed', cmd, e);
  }
});

function createMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'pmt-img', title: 'PMT: Tải ảnh này (ưu tiên bản gốc)', contexts: ['image'] });
    chrome.contextMenus.create({ id: 'pmt-media', title: 'PMT: Tải video/audio này', contexts: ['video', 'audio'] });
    chrome.contextMenus.create({ id: 'pmt-link', title: 'PMT: Tải file của liên kết', contexts: ['link'] });
    chrome.contextMenus.create({ id: 'pmt-shot', title: 'PMT: Chụp toàn trang', contexts: ['page'] });
  });
}

async function probeImage(url, referer) {
  const id = await addHeaderRule({ hosts: [hostOf(url)], referer, origin: false }).catch(() => null);
  try {
    const r = await fetch(url, { method: 'GET', credentials: 'include', headers: { Range: 'bytes=0-0' } });
    return r.ok && (r.headers.get('content-type') || '').startsWith('image/');
  } catch {
    return false;
  } finally {
    await removeRule(id);
  }
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  try {
    const referer = info.frameUrl || info.pageUrl || tab?.url || '';
    if (info.menuItemId === 'pmt-shot' && tab) return await shot.captureFull(tab);
    let url = info.menuItemId === 'pmt-link' ? info.linkUrl : info.srcUrl;
    if (!url) return;
    if (url.startsWith('blob:')) {
      if (tab) await shot.flash(tab.id, 'PMT: video dạng blob (MSE). Mở PMT (Alt+Shift+M) và bấm Tải để lưu toàn bộ video.');
      return;
    }
    if (info.menuItemId === 'pmt-img') {
      const s = await getSettings();
      const hi = s.preferOriginalImages ? upgradeImageUrl(url) : null;
      if (hi && (await probeImage(hi, referer))) url = hi;
    }
    const ext = extFromUrl(url) || (info.mediaType === 'image' ? 'jpg' : info.mediaType === 'audio' ? 'mp3' : info.mediaType === 'video' ? 'mp4' : '');
    await jobs.downloadUrl({ url, referer, name: baseNameFromUrl(url) || 'file', ext, kind: info.mediaType || 'file' });
  } catch (e) {
    console.warn('[PMT] context menu failed', e);
  }
});

// =============================================================== lifecycle
chrome.runtime.onInstalled.addListener(() => {
  createMenus();
  chrome.action.setBadgeBackgroundColor({ color: '#0f766e' });
  sweepRules().catch(() => {});
});
chrome.runtime.onStartup.addListener(() => {
  chrome.action.setBadgeBackgroundColor({ color: '#0f766e' });
  sweepRules().catch(() => {});
});
sweepRules().catch(() => {});

// Exposed for debugging from the service-worker console.
self.PMT = { store, jobs, native, shot, getSettings, handlers: HANDLERS };
