// Download jobs: browser downloads, image batches, in-browser HLS assembly,
// helper (yt-dlp / ffmpeg) jobs, and "blob:" (MSE) videos saved from the page.
import { uid, throttle, hostOf, sanitizeFilename, downloadsRootFrom } from '../lib/util.js';
import { getSettings } from '../lib/settings.js';
import { NEEDS_LOGIN, ytError } from '../lib/youtube.js';
import { parseM3U8, isFmp4, pickVariant } from '../lib/hls.js';
import { addHeaderRule, removeRule, cookiesTxt, fetchText } from './net.js';
import * as native from './native.js';
import { callOffscreen, closeOffscreen } from './offscreen-client.js';

const jobs = new Map();
let loaded = null;
const DL_KEY = 'dlMap'; // { [downloadId]: { jobId, ruleId, blobUrl } }
const MSE_KEY = 'mseSessions'; // { [sid]: { title, expected, files: {kind: path}, jobId } }
const MSE_NAME = /(?:^|[\\/])pmt-mse-([a-z0-9]+)-(video|audio|track)(\d*)(?: \(\d+\))?\.(\w+)$/i;

async function ensureLoaded() {
  if (!loaded) {
    loaded = chrome.storage.session.get('jobs').then((r) => {
      for (const j of r.jobs || []) if (!jobs.has(j.id)) jobs.set(j.id, j);
    });
  }
  await loaded;
}

const saveJobs = throttle(() => {
  const list = [...jobs.values()].sort((a, b) => a.created - b.created).slice(-80);
  chrome.storage.session.set({ jobs: list }).catch(() => {});
}, 400);

const broadcast = throttle(() => {
  chrome.runtime.sendMessage({ type: 'jobs-updated' }).catch(() => {});
}, 300);

function countActiveHelperJobs() {
  let n = 0;
  for (const j of jobs.values()) if ((j.type === 'helper' || j.type === 'mse') && j.status === 'running') n++;
  native.setActiveJobs(n);
}

export async function listJobs() {
  await ensureLoaded();
  return [...jobs.values()].sort((a, b) => b.created - a.created);
}

export async function upsertJob(patch) {
  await ensureLoaded();
  const cur = jobs.get(patch.id) || { created: Date.now() };
  const next = { ...cur, ...patch, updated: Date.now() };
  jobs.set(patch.id, next);
  saveJobs();
  broadcast();
  countActiveHelperJobs();
  notifyTab(next, cur.status);
  return next;
}

// Jobs started from the button on a YouTube page report their progress to that tab.
const tabSent = new Map(); // jobId -> time of the last message
function notifyTab(j, before) {
  if (j.tabId == null || !j.ytId) return;
  const now = Date.now();
  if (j.status === 'running' && before === 'running' && now - (tabSent.get(j.id) || 0) < 400) return;
  tabSent.set(j.id, now);
  if (j.status !== 'running') tabSent.delete(j.id);
  const job = { id: j.id, ytId: j.ytId, key: j.choiceKey, label: j.label, status: j.status, progress: j.progress, stage: j.stage || '', speed: j.speed || '', error: j.error || '' };
  chrome.tabs.sendMessage(j.tabId, { type: 'yt:job', job }).catch(() => {});
}

async function failJob(id, err) {
  const msg = String(err?.message || err || 'Lỗi không rõ');
  console.warn('[PMT] job failed', id, msg);
  return upsertJob({ id, status: 'error', error: msg });
}

export async function clearFinished() {
  await ensureLoaded();
  for (const [id, j] of jobs) if (j.status !== 'running') jobs.delete(id);
  saveJobs();
  broadcast();
}

// downloadId -> job link. Kept in memory (no read-modify-write races) and mirrored.
let dl = null;
const saveDl = throttle(() => chrome.storage.session.set({ [DL_KEY]: dl }).catch(() => {}), 200);
async function dlMap() {
  if (!dl) {
    const r = await chrome.storage.session.get(DL_KEY);
    dl = dl || r[DL_KEY] || {};
  }
  return dl;
}
async function setDl(id, value) {
  const m = await dlMap();
  if (value) m[id] = value;
  else delete m[id];
  saveDl();
}

/** "<name>.<ext>" for chrome.downloads: files go straight into the folder, no subfolders. */
export function buildPath(name, ext) {
  return sanitizeFilename(name) + (ext ? `.${String(ext).replace(/^\./, '')}` : '');
}

// ---------------------------------------------------------------- save location

/**
 * Starts one chrome.downloads download, following "Vị trí lưu":
 * mode 'ask' shows the browser's "Save as" dialog (not for batches, which would open
 * one dialog per file). Mode 'folder' is handled when the download finishes (relocate).
 */
export async function startDownload({ url, filename, many = false }) {
  const s = await getSettings();
  return chrome.downloads.download({ url, filename, conflictAction: 'uniquify', saveAs: s.saveMode === 'ask' && !many });
}

const isCanceled = (e) => /cancel/i.test(String(e?.message || e));

/**
 * PMT's own folder (mode 'folder'): the one set in "Vị trí lưu", else the user's Downloads
 * folder as the helper reports it. '' when neither is known (no helper yet).
 */
export async function saveFolder(s) {
  if (s.saveDir) return s.saveDir;
  const st = await native.current();
  return (st?.ok && st.defaultOutDir) || '';
}

/** Folder for files the helper writes itself (yt-dlp, ffmpeg); '' lets the helper choose. */
export async function helperOutDir() {
  const s = await getSettings();
  if (s.saveMode === 'folder') {
    const dir = await saveFolder(s);
    if (dir) return dir;
  }
  if (s.helperOutDir) return s.helperOutDir;
  const { downloadsRoot } = await chrome.storage.local.get('downloadsRoot');
  return downloadsRoot || '';
}

/** Remembers the browser's Downloads folder (shown in the settings, used for helper output). */
async function learnDownloadsRoot(absPath, relPath) {
  const root = downloadsRootFrom(absPath, relPath);
  if (!root) return;
  const cur = (await chrome.storage.local.get('downloadsRoot')).downloadsRoot;
  if (cur !== root) await chrome.storage.local.set({ downloadsRoot: root });
}

/**
 * Mode 'folder': the helper moves a finished download straight into PMT's folder, under
 * the name PMT asked for ("a.mp4", not the browser's "a (1).mp4"). Without the helper the
 * file stays in the browser's Downloads folder; a note says so when a folder was set.
 * @returns {Promise<{file: string, moved?: boolean, note?: string}>}
 */
async function relocate(file, relPath) {
  const s = await getSettings();
  if (s.saveMode !== 'folder' || !file) return { file };
  const dir = await saveFolder(s);
  const where = dir || 'thư mục lưu của PMT';
  if (!dir || !(await native.current())?.ok) return s.saveDir ? { file, note: `Chưa chuyển được vào ${where} (helper không chạy); file vẫn ở thư mục Downloads của trình duyệt.` } : { file };
  try {
    const r = await native.request('move', { src: file, dir, name: String(relPath || '').split('/').pop() }, 120000);
    return r.path === file ? { file } : { file: r.path, moved: true };
  } catch (e) {
    const why = /không hỗ trợ/i.test(e.message) ? 'helper cũ, chạy lại helper\\install.cmd' : e.message;
    return { file, note: `Chưa chuyển được vào ${where} (${why}); file vẫn ở thư mục Downloads của trình duyệt.` };
  }
}

// ---------------------------------------------------------------- browser downloads

// chrome.downloads cannot send the page Referer (declarativeNetRequest does not touch
// download requests). Files are first tried there (streams to disk, resumable); when the
// server refuses (hotlink protection), they are fetched again in the offscreen document,
// where the Referer rule does apply, and saved from a Blob.
const RETRYABLE = new Set(['SERVER_FORBIDDEN', 'SERVER_UNAUTHORIZED', 'SERVER_FAILED', 'SERVER_BAD_CONTENT', 'NETWORK_FAILED', 'SERVER_NO_RANGE']);

/** One file through chrome.downloads, with the Referer fallback described above. */
export async function downloadUrl({ url, referer, name, ext, title, kind = 'file' }) {
  const filename = buildPath(name, ext);
  const job = await upsertJob({ id: uid(), type: 'browser', kind, title: title || filename, status: 'running', progress: null, fetches: {} });
  try {
    const downloadId = await startDownload({ url, filename });
    await setDl(downloadId, { jobId: job.id, url, filename, referer });
    await upsertJob({ id: job.id, downloadId });
  } catch (e) {
    if (isCanceled(e)) await upsertJob({ id: job.id, status: 'canceled' });
    else if (/^https?:/.test(url)) await retryViaFetch(job.id, { url, filename, referer });
    else await failJob(job.id, e);
  }
  return job.id;
}

/** Saves a file PMT made itself (screenshot Blob URL) as a job that follows the save location. */
export async function saveGenerated({ url, filename, kind = 'file', title }) {
  const job = await upsertJob({ id: uid(), type: 'browser', kind, title: title || filename.split('/').pop(), status: 'running', progress: null });
  try {
    const downloadId = await startDownload({ url, filename });
    await setDl(downloadId, { jobId: job.id, filename, blobUrl: url.startsWith('blob:') ? url : undefined });
    await upsertJob({ id: job.id, downloadId });
  } catch (e) {
    if (isCanceled(e)) await upsertJob({ id: job.id, status: 'canceled' });
    else await failJob(job.id, e);
  }
  return job.id;
}

async function retryViaFetch(jobId, ref) {
  await ensureLoaded();
  const job = jobs.get(jobId);
  if (!job) return;
  const key = job.type === 'batch' ? `${jobId}#${uid(5)}` : jobId;
  const ruleId = await addHeaderRule({ hosts: [hostOf(ref.url)], referer: ref.referer, ttl: 3 * 3600e3 }).catch(() => null);
  const cur = jobs.get(jobId);
  cur.fetches = cur.fetches || {};
  cur.fetches[key] = { filename: ref.filename, ruleId }; // mutate in place: no lost keys
  await upsertJob({ id: jobId, fetches: cur.fetches, stage: job.type === 'batch' ? job.stage : 'Thử lại với Referer của trang…' });
  try {
    await callOffscreen('fetch-start', { jobId: key, url: ref.url });
  } catch (e) {
    await onOffscreenEvent({ type: 'off:error', jobId: key, error: e.message });
  }
}

/** Many images as one batch job. images: [{url, name, ext}] */
export async function downloadImages({ images, referer }) {
  const site = hostOf(referer || images[0]?.url || '').replace(/^www\./, '') || 'trang';
  const job = await upsertJob({
    id: uid(),
    type: 'batch',
    kind: 'image',
    title: `${images.length} ảnh – ${site}`,
    status: 'running',
    progress: 0,
    total: images.length,
    done: 0,
    failed: 0,
    downloadIds: [],
    fetches: {},
  });
  const ids = [];
  const used = new Set();
  for (const img of images) {
    let base = sanitizeFilename(img.name || 'image', 100);
    let n = 1;
    while (used.has(`${base}.${img.ext}`.toLowerCase())) base = `${sanitizeFilename(img.name || 'image', 96)} (${++n})`;
    used.add(`${base}.${img.ext}`.toLowerCase());
    const filename = `${base}.${img.ext || 'jpg'}`;
    try {
      const id = await startDownload({ url: img.url, filename, many: true });
      ids.push(id);
      await setDl(id, { jobId: job.id, batch: true, url: img.url, filename, referer });
    } catch (e) {
      console.warn('[PMT] image download failed', img.url, e);
      await batchItemDone(job.id, false);
    }
  }
  await upsertJob({ id: job.id, downloadIds: ids, downloadId: ids[ids.length - 1] });
  return job.id;
}

async function batchItemDone(jobId, ok, file) {
  await ensureLoaded();
  const job = jobs.get(jobId);
  if (!job) return;
  const done = (job.done || 0) + (ok ? 1 : 0);
  const failed = (job.failed || 0) + (ok ? 0 : 1);
  const finished = done + failed >= job.total;
  await upsertJob({
    id: jobId,
    done,
    failed,
    progress: (done + failed) / job.total,
    status: finished ? (done ? 'done' : 'error') : 'running',
    error: finished && !done ? 'Tất cả ảnh đều lỗi.' : job.error,
    file: file || job.file,
  });
}

export async function onDownloadChanged(delta) {
  const state = delta.state?.current;
  if (state !== 'complete' && state !== 'interrupted') return;
  const [item] = await chrome.downloads.search({ id: delta.id });
  if (item && state === 'complete' && MSE_NAME.test(item.filename)) await onMseFileDone(item);

  // A fast download can finish before download() resolved and its entry was stored.
  let ref = null;
  for (let i = 0; i < 10 && !ref; i++) {
    ref = (await dlMap())[delta.id];
    if (!ref) await new Promise((r) => setTimeout(r, 150));
  }
  if (!ref) return;
  await ensureLoaded();
  const job = jobs.get(ref.jobId);
  await setDl(delta.id, null);
  if (ref.blobUrl) callOffscreen('revoke', { url: ref.blobUrl }).catch(() => {});
  await removeRule(ref.ruleId);
  if (!job) return;
  const reason = item?.error || delta.error?.current || 'INTERRUPTED';

  if (state === 'interrupted' && RETRYABLE.has(reason) && !ref.blobUrl && /^https?:/.test(ref.url || '') && job.status === 'running') {
    console.info('[PMT] retrying with page Referer:', reason, ref.url);
    chrome.downloads.erase({ id: delta.id }).catch(() => {});
    await retryViaFetch(job.id, ref);
    return;
  }

  let placed = { file: item?.filename || '' };
  if (state === 'complete' && placed.file) {
    const s = await getSettings();
    if (s.saveMode !== 'ask') await learnDownloadsRoot(placed.file, ref.filename);
    if (ref.filename && !MSE_NAME.test(placed.file)) placed = await relocate(placed.file, ref.filename);
  }

  if (job.type === 'batch') {
    if (placed.moved) await upsertJob({ id: job.id, moved: true });
    if (placed.note) await upsertJob({ id: job.id, note: placed.note });
    await batchItemDone(job.id, state === 'complete', placed.file);
    return;
  }

  if (state === 'complete') {
    await upsertJob({ id: job.id, status: 'done', progress: 1, file: placed.file, moved: !!placed.moved, note: placed.note || job.note, stage: '', speed: '', downloadId: delta.id });
  } else {
    await upsertJob({
      id: job.id,
      status: reason === 'USER_CANCELED' ? 'canceled' : 'error',
      error: reason === 'USER_CANCELED' ? '' : `Tải thất bại (${reason}).`,
    });
  }
  maybeCloseOffscreen();
}

// ---------------------------------------------------------------- HLS in the browser

/** Downloads one HLS media playlist without the helper (no AES, no live). */
export async function downloadHlsInBrowser({ playlistUrl, referer, title, kind = 'video', maxHeight }) {
  const job = await upsertJob({ id: uid(), type: 'hls-browser', kind: 'hls', title, status: 'running', progress: 0 });
  try {
    let pl = parseM3U8(await fetchText(playlistUrl, { referer }), playlistUrl);
    if (pl.type === 'master') {
      // Master playlist: pick the best variant <= maxHeight (and its separate audio, if any).
      const v = pickVariant(pl.variants, maxHeight || (await getSettings()).maxHeight);
      if (!v) throw new Error('Playlist không có chất lượng nào.');
      const audio = pl.audios.filter((a) => a.url && (!v.audio || a.groupId === v.audio));
      const a = audio.find((x) => x.default) || audio[0];
      if (a) downloadHlsInBrowser({ playlistUrl: a.url, referer, title: `${title} (audio)`, kind: 'audio' });
      playlistUrl = v.url;
      if (v.height) await upsertJob({ id: job.id, title: `${title} [${v.height}p]` });
      title = v.height ? `${title} [${v.height}p]` : title;
      pl = parseM3U8(await fetchText(playlistUrl, { referer }), playlistUrl);
    }
    if (pl.type !== 'media') throw new Error('Playlist lồng nhau không hỗ trợ.');
    if (pl.drm) throw new Error('Luồng có DRM – PMT không hỗ trợ.');
    if (pl.encrypted) throw new Error('Luồng mã hoá AES-128: cài helper để tải.');
    if (!pl.endList) throw new Error('Luồng trực tiếp (live): cài helper để ghi.');
    if (!pl.segments.length) throw new Error('Playlist không có đoạn nào.');
    const hosts = new Set([hostOf(playlistUrl)]);
    for (const s of pl.segments) hosts.add(hostOf(s.url));
    if (pl.map) hosts.add(hostOf(pl.map.url));
    const ruleId = await addHeaderRule({ hosts: [...hosts], referer, ttl: 6 * 3600e3 });
    const fmp4 = isFmp4(pl);
    const audioOnly = kind === 'audio';
    const ext = audioOnly ? (fmp4 ? 'm4a' : /\.aac(\?|$)/i.test(pl.segments[0].url) ? 'aac' : 'ts') : fmp4 ? 'mp4' : 'ts';
    const filename = buildPath(title, ext);
    await upsertJob({ id: job.id, ruleId, filename, total: pl.segments.length });
    await callOffscreen('hls-start', {
      jobId: job.id,
      segments: pl.segments,
      map: pl.map,
      mime: ext === 'mp4' ? 'video/mp4' : ext === 'm4a' ? 'audio/mp4' : ext === 'aac' ? 'audio/aac' : 'video/mp2t',
    });
  } catch (e) {
    await failJob(job.id, e);
  }
  return job.id;
}

/** Messages from the offscreen document: HLS assembly and Referer-fallback fetches. */
export async function onOffscreenEvent(msg) {
  await ensureLoaded();
  const key = String(msg.jobId);
  const job = jobs.get(key.split('#')[0]);
  if (!job) return;
  if (job.type === 'mux-browser') return onMuxEvent(job, msg);
  if (job.type !== 'hls-browser') return onFetchEvent(job, key, msg);
  if (msg.type === 'off:progress') {
    await upsertJob({ id: job.id, progress: msg.total ? msg.done / msg.total : 0, speed: msg.speed || '', bytes: msg.bytes || 0 });
  } else if (msg.type === 'off:error') {
    await removeRule(job.ruleId);
    await upsertJob({ id: job.id, status: msg.canceled ? 'canceled' : 'error', error: msg.canceled ? '' : msg.error });
    maybeCloseOffscreen();
  } else if (msg.type === 'off:done') {
    await removeRule(job.ruleId);
    try {
      const downloadId = await startDownload({ url: msg.url, filename: job.filename });
      await setDl(downloadId, { jobId: job.id, ruleId: null, blobUrl: msg.url, filename: job.filename });
      await upsertJob({ id: job.id, downloadId, progress: 1, speed: '' });
    } catch (e) {
      callOffscreen('revoke', { url: msg.url }).catch(() => {});
      if (isCanceled(e)) await upsertJob({ id: job.id, status: 'canceled' });
      else await failJob(job.id, e);
    }
  }
}

async function onFetchEvent(job, key, msg) {
  const f = job.fetches?.[key];
  if (!f) return;
  const isBatch = job.type === 'batch';
  if (msg.type === 'off:progress') {
    if (!isBatch) await upsertJob({ id: job.id, progress: msg.total ? msg.done / msg.total : null, speed: msg.speed || '' });
    return;
  }
  delete job.fetches[key];
  await removeRule(f.ruleId);
  await upsertJob({ id: job.id, fetches: job.fetches });
  if (msg.type === 'off:error') {
    if (isBatch) await batchItemDone(job.id, false);
    else await upsertJob({ id: job.id, status: msg.canceled ? 'canceled' : 'error', error: msg.canceled ? '' : `Tải thất bại: ${msg.error}`, stage: '' });
    maybeCloseOffscreen();
    return;
  }
  try {
    const downloadId = await startDownload({ url: msg.url, filename: f.filename, many: isBatch });
    await setDl(downloadId, { jobId: job.id, blobUrl: msg.url, batch: isBatch, filename: f.filename });
    if (!isBatch) await upsertJob({ id: job.id, downloadId, stage: '' });
  } catch (e) {
    callOffscreen('revoke', { url: msg.url }).catch(() => {});
    if (isBatch) await batchItemDone(job.id, false);
    else if (isCanceled(e)) await upsertJob({ id: job.id, status: 'canceled', stage: '' });
    else await failJob(job.id, e);
  }
}

// ---------------------------------------------------------------- DASH video + audio (social media)

/**
 * Downloads a video-only and an audio-only track and joins them into one MP4.
 * First in the offscreen document (no helper needed); if that is impossible, with
 * ffmpeg through the helper; without the helper, as two separate files.
 */
export async function muxDash({ videoUrl, audioUrl, referer, name, title }) {
  const filename = buildPath(name || 'video', 'mp4');
  const job = await upsertJob({
    id: uid(),
    type: 'mux-browser',
    kind: 'video',
    title: title || filename.split('/').pop(),
    status: 'running',
    progress: 0,
    stage: 'Đang tải video + tiếng…',
    filename,
    videoUrl,
    audioUrl,
    referer: referer || '',
    name: name || 'video',
  });
  const ruleId = await addHeaderRule({ hosts: [hostOf(videoUrl), hostOf(audioUrl)], referer, ttl: 6 * 3600e3 }).catch(() => null);
  await upsertJob({ id: job.id, ruleId });
  try {
    await callOffscreen('mux-start', { jobId: job.id, videoUrl, audioUrl });
  } catch (e) {
    await onMuxEvent(jobs.get(job.id), { type: 'off:error', error: e.message, code: 'OFFSCREEN' });
  }
  return job.id;
}

async function onMuxEvent(job, msg) {
  if (msg.type === 'off:progress') {
    await upsertJob({ id: job.id, progress: msg.total ? msg.done / msg.total : null, speed: msg.speed || '', stage: msg.stage || job.stage });
    return;
  }
  if (msg.type === 'off:done') {
    await removeRule(job.ruleId);
    try {
      const downloadId = await startDownload({ url: msg.url, filename: job.filename });
      await setDl(downloadId, { jobId: job.id, blobUrl: msg.url, filename: job.filename });
      await upsertJob({ id: job.id, downloadId, progress: 1, speed: '', stage: 'Đang lưu…' });
    } catch (e) {
      callOffscreen('revoke', { url: msg.url }).catch(() => {});
      if (isCanceled(e)) await upsertJob({ id: job.id, status: 'canceled', stage: '' });
      else await failJob(job.id, e);
    }
    return;
  }
  // off:error
  await removeRule(job.ruleId);
  if (msg.canceled) {
    await upsertJob({ id: job.id, status: 'canceled', stage: '' });
    maybeCloseOffscreen();
    return;
  }
  if (msg.code === 'DRM') {
    await failJob(job.id, msg.error);
    return;
  }
  console.info('[PMT] in-browser mux failed, falling back:', msg.code, msg.error);
  const s = await getSettings();
  const st = await native.ping();
  if (st.ok && st.ffmpeg) {
    await upsertJob({ id: job.id, type: 'helper', stage: 'Ghép bằng ffmpeg (helper)…', progress: 0, speed: '' });
    try {
      await native.request('mux', {
        jobId: job.id,
        video: job.videoUrl,
        audio: job.audioUrl,
        referer: job.referer,
        userAgent: navigator.userAgent,
        title: job.name,
        outDir: await helperOutDir(),
      });
    } catch (e) {
      await failJob(job.id, e);
    }
    return;
  }
  // No helper: save both tracks as they are.
  await downloadUrl({ url: job.videoUrl, referer: job.referer, name: `${job.name} (video)`, ext: 'mp4', kind: 'video' });
  await downloadUrl({ url: job.audioUrl, referer: job.referer, name: `${job.name} (audio)`, ext: 'm4a', kind: 'audio' });
  await upsertJob({
    id: job.id,
    status: 'error',
    stage: '',
    error: `Không ghép được trong trình duyệt (${msg.error}). Đã tải video và tiếng thành 2 file riêng; cài helper để ghép tự động.`,
  });
  maybeCloseOffscreen();
}

let closeTimer = null;
function maybeCloseOffscreen() {
  clearTimeout(closeTimer);
  closeTimer = setTimeout(async () => {
    await ensureLoaded();
    const busy = [...jobs.values()].some((j) => j.status === 'running' && (j.type === 'hls-browser' || j.type === 'mux-browser' || Object.keys(j.fetches || {}).length));
    const m = await dlMap();
    const blobs = Object.values(m).some((r) => r.blobUrl);
    if (!busy && !blobs) closeOffscreen();
  }, 15000);
}

// ---------------------------------------------------------------- helper (yt-dlp)

/**
 * Sends a URL (page, m3u8, mpd or direct file) to yt-dlp through the helper.
 * @param {{url:string, referer?:string, pageUrl?:string, title?:string, maxHeight?:number, format?:string, kind?:string}} o
 */
/**
 * One yt-dlp download through the helper. o.cookies: 'yes' / 'no' overrides the "send
 * cookies" setting (YouTube works best without them: they are only sent when the video
 * needs a signed-in session). o.audioFormat 'mp3' / 'm4a': audio only. A YouTube job
 * (o.ytId) that fails for want of a session is tried once more with the cookies.
 */
export async function downloadViaHelper(o) {
  const s = await getSettings();
  const yt = o.ytId ? { ytId: o.ytId, tabId: o.tabId ?? null, choiceKey: o.choiceKey || '', label: o.label || '' } : {};
  const job = await upsertJob({ id: uid(), type: 'helper', kind: o.kind || 'video', title: o.title || o.url, status: 'running', progress: 0, stage: 'Đang khởi động yt-dlp…', ...yt });
  const withCookies = o.cookies === 'yes' || (o.cookies !== 'no' && s.sendCookies);
  try {
    const st = await native.ping();
    if (!st.ok) throw new Error(st.error || 'Chưa cài helper.');
    if (!st.ytdlp) throw new Error('Helper chưa có yt-dlp (chạy lại install.cmd).');
    const req = {
      jobId: job.id,
      url: o.url,
      referer: o.referer || o.pageUrl || '',
      userAgent: navigator.userAgent,
      maxHeight: o.maxHeight || s.maxHeight,
      format: o.format || '',
      audioFormat: o.audioFormat || '',
      preferH264: s.preferH264,
      outDir: await helperOutDir(),
      title: o.title || '',
      // Stream URLs (m3u8/mpd/files) have no real title in yt-dlp: name them after the page.
      nameFromTitle: !['page', 'audio'].includes(o.kind),
    };
    await upsertJob({ id: job.id, req, withCookies, cookieUrls: [o.pageUrl, o.url].filter(Boolean) });
    await native.request('download', { ...req, cookies: withCookies ? await cookiesTxt([o.pageUrl, o.url]) : '' }, 30000);
  } catch (e) {
    await failJob(job.id, o.ytId ? ytError(e.message) : e);
  }
  return job.id;
}

/** A YouTube download that needs a signed-in session: once more, with the cookies. */
async function retryWithCookies(job, error) {
  if (!job.ytId || job.withCookies || !job.req || !NEEDS_LOGIN.test(error || '')) return false;
  if (!(await getSettings()).sendCookies) return false;
  const cookies = await cookiesTxt(job.cookieUrls || []);
  if (!cookies) return false;
  await upsertJob({ id: job.id, status: 'running', progress: 0, error: '', withCookies: true, stage: 'Thử lại với phiên đăng nhập YouTube…' });
  try {
    await native.request('download', { ...job.req, cookies }, 30000);
  } catch (e) {
    await failJob(job.id, ytError(e.message));
  }
  return true;
}

/** yt-dlp -J for the quality picker. */
export async function helperInfo({ url, pageUrl }) {
  const s = await getSettings();
  const cookies = s.sendCookies ? await cookiesTxt([pageUrl, url]) : '';
  return native.request('info', { url, referer: pageUrl || '', userAgent: navigator.userAgent, cookies }, 120000);
}

export async function onHelperEvent(msg) {
  await ensureLoaded();
  if (msg.type === 'disconnect') {
    for (const j of jobs.values()) {
      if ((j.type === 'helper' || j.type === 'mse') && j.status === 'running') await failJob(j.id, msg.error);
    }
    return;
  }
  const job = jobs.get(msg.jobId);
  if (!job) return;
  if (msg.status === 'error' && (await retryWithCookies(job, msg.error))) return;
  const patch = { id: job.id };
  for (const k of ['status', 'progress', 'speed', 'eta', 'file', 'error', 'stage', 'title']) if (msg[k] !== undefined) patch[k] = msg[k];
  if (job.ytId && patch.error) patch.error = ytError(patch.error);
  await upsertJob(patch);
}

// ---------------------------------------------------------------- blob (MSE) videos

const clock = (sec) => {
  const t = Math.max(0, Math.round(sec || 0));
  const h = Math.floor(t / 3600);
  const mm = String(Math.floor((t % 3600) / 60)).padStart(h ? 2 : 1, '0');
  return `${h ? `${h}:` : ''}${mm}:${String(t % 60).padStart(2, '0')}`;
};
const megabytes = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : `${Math.round((n || 0) / 1e6)} MB`);

/**
 * Saves a whole "blob:" video: the page hook makes the player load every part of the video
 * while it stays paused, then hands the data to the receiver frame (see content/hook.js).
 * One job per media source; a second click while it runs returns the same job.
 */
export async function startGrab({ tabId, frameId = 0, msId, title, pageUrl }) {
  await ensureLoaded();
  const msKey = `${frameId}:${msId}`;
  for (const j of jobs.values()) if (j.type === 'grab' && j.status === 'running' && j.tabId === tabId && j.msKey === msKey) return j.id;
  const job = await upsertJob({ id: uid(), type: 'grab', kind: 'video', title: title || 'video', status: 'running', progress: 0, stage: 'Đang chuẩn bị…', phase: 'load', tabId, frameId, msId, msKey, pageUrl });
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'mse-cmd', cmd: 'grab', msId, gid: job.id, title: job.title }, { frameId });
  } catch {
    await failJob(job.id, 'Trang không phản hồi. Tải lại trang rồi thử lại.');
  }
  return job.id;
}

/** Progress and results the page reports (via content/bridge.js). */
export async function onGrabEvent(m, tabId) {
  await ensureLoaded();
  const job = jobs.get(m.gid);
  if (!job || job.type !== 'grab' || job.tabId !== tabId || job.status !== 'running') return;
  if (job.downloadId != null) return; // the file is already with chrome.downloads
  const ratio = m.duration > 0 ? Math.min(1, m.covered / m.duration) : 0;
  switch (m.state) {
    case 'progress':
      if (job.phase !== 'load') return;
      await upsertJob({ id: job.id, progress: 0.95 * ratio, stage: `Đã tải ${clock(m.covered)} / ${clock(m.duration)} · ${megabytes(m.bytes)}` });
      break;
    case 'saving':
      await upsertJob({ id: job.id, phase: 'save', progress: 0.95, stage: `Đang ghép thành file MP4 (${megabytes(m.bytes)})…`, note: m.note || job.note || '' });
      break;
    case 'canceled':
      await upsertJob({ id: job.id, status: 'canceled', stage: '' });
      break;
    case 'error':
      await failJob(job.id, m.error);
      break;
  }
}

/** The receiver built the file: name it like other downloads of this page. */
export async function grabFile({ gid, ext, duration, covered, gaps, note }) {
  await ensureLoaded();
  const job = jobs.get(gid);
  if (!job || job.type !== 'grab' || job.status !== 'running') throw new Error('Tác vụ đã bị huỷ.');
  const s = await getSettings();
  const filename = buildPath(job.title, ext === 'm4a' ? 'm4a' : 'mp4');
  const notes = [];
  if (note) notes.push(String(note));
  const holes = (Array.isArray(gaps) ? gaps : []).filter((g) => Array.isArray(g) && g[1] > g[0]);
  if (holes.length) notes.push(`Thiếu ${holes.length} đoạn (từ ${clock(holes[0][0])}) – trình phát không tải được phần này.`);
  else if (duration > 0 && covered < duration - Math.max(2, duration * 0.02)) notes.push(`Chỉ có ${clock(covered)} / ${clock(duration)}.`);
  await upsertJob({ id: gid, phase: 'save', progress: 0.97, stage: s.saveMode === 'ask' ? 'Chọn nơi lưu file…' : 'Đang lưu file…', note: notes.join(' ') });
  return { filename, saveAs: s.saveMode === 'ask' };
}

export async function grabDownload({ gid, downloadId, filename }) {
  await ensureLoaded();
  const job = jobs.get(gid);
  if (!job || job.type !== 'grab') return;
  await setDl(downloadId, { jobId: gid, filename });
  await upsertJob({ id: gid, downloadId, stage: 'Đang lưu file…' });
}

export async function grabFailed({ gid, canceled, error }) {
  await ensureLoaded();
  const job = jobs.get(gid);
  if (!job || job.status !== 'running') return;
  if (canceled) await upsertJob({ id: gid, status: 'canceled', stage: '' });
  else await failJob(gid, error);
}

/** The page of a running download closed or stopped answering. */
export async function failTabGrabs(tabId, why) {
  await ensureLoaded();
  for (const j of jobs.values()) {
    if (j.type === 'grab' && j.status === 'running' && j.tabId === tabId && j.downloadId == null) await failJob(j.id, why);
  }
}

/** Running page downloads that stopped reporting (page reloaded, frame gone). */
export async function sweepGrabs() {
  await ensureLoaded();
  const now = Date.now();
  for (const j of jobs.values()) {
    if (j.type === 'grab' && j.status === 'running' && j.phase === 'load' && now - (j.updated || 0) > 90e3) {
      await failJob(j.id, 'Trang ngừng phản hồi (đã tải lại hoặc chuyển trang?).');
    }
  }
}

/** Called when the separate tracks of a blob video start downloading (WebM, or no receiver frame). */
export async function registerMseSession({ sid, title, files, jobId }) {
  await ensureLoaded();
  const all = (await chrome.storage.session.get(MSE_KEY))[MSE_KEY] || {};
  const prev = jobId && jobs.get(jobId);
  const job = await upsertJob({ id: prev ? jobId : uid(), type: 'mse', kind: 'video', title: prev?.title || title || 'video', status: 'running', progress: null, stage: `Đang lưu ${files.length} track…` });
  all[sid] = { title, expected: files.length, files: all[sid]?.files || {}, jobId: job.id };
  await chrome.storage.session.set({ [MSE_KEY]: all });
  await checkMseComplete(sid);
}

async function onMseFileDone(item) {
  const m = item.filename.match(MSE_NAME);
  if (!m) return;
  const [, sid, kind, idx] = m;
  const all = (await chrome.storage.session.get(MSE_KEY))[MSE_KEY] || {};
  const sess = all[sid] || (all[sid] = { title: '', expected: 0, files: {}, jobId: null });
  sess.files[`${kind}${idx}`] = item.filename;
  await chrome.storage.session.set({ [MSE_KEY]: all });
  await checkMseComplete(sid);
}

async function checkMseComplete(sid) {
  const all = (await chrome.storage.session.get(MSE_KEY))[MSE_KEY] || {};
  const sess = all[sid];
  if (!sess?.jobId || !sess.expected) return;
  const paths = Object.entries(sess.files);
  if (paths.length < sess.expected) return;
  delete all[sid];
  await chrome.storage.session.set({ [MSE_KEY]: all });

  const video = paths.find(([k]) => k.startsWith('video'))?.[1];
  const audio = paths.find(([k]) => k.startsWith('audio'))?.[1];
  const s = await getSettings();
  if (video && audio && s.autoMergeMse) {
    const st = await native.ping();
    if (st.ok && st.ffmpeg) {
      await upsertJob({ id: sess.jobId, type: 'mse', status: 'running', stage: 'Đang ghép video + audio (ffmpeg)…' });
      try {
        await native.request('merge', {
          jobId: sess.jobId,
          video,
          audio,
          title: sess.title || 'video',
          deleteSources: s.deleteMseSources,
          outDir: await helperOutDir(),
        });
      } catch (e) {
        await failJob(sess.jobId, e);
      }
      return;
    }
    const placed = await relocateTracks([video, audio]);
    await upsertJob({
      id: sess.jobId,
      status: 'done',
      progress: 1,
      file: placed[0].file,
      moved: !!placed[0].moved,
      stage: '',
      note: placed[0].note || 'Đã lưu video và audio riêng. Cài helper để ghép tự động.',
    });
    return;
  }
  const placed = await relocateTracks(paths.map(([, p]) => p));
  const first = placed.find((x) => x.file.includes('video')) || placed[0];
  await upsertJob({ id: sess.jobId, status: 'done', progress: 1, file: first.file, moved: !!first.moved, note: first.note || '', stage: '' });
}

/** Unmerged MSE tracks follow the save location too. */
async function relocateTracks(files) {
  const out = [];
  for (const f of files) out.push(await relocate(f, f.split(/[\\/]/).pop()));
  return out;
}

// ---------------------------------------------------------------- cancel / open

export async function cancelJob(id) {
  await ensureLoaded();
  const job = jobs.get(id);
  if (!job || job.status !== 'running') return;
  if (job.type === 'grab') {
    if (job.phase === 'load') chrome.tabs.sendMessage(job.tabId, { type: 'mse-cmd', cmd: 'grab-cancel', gid: id }, { frameId: job.frameId || 0 }).catch(() => {});
  } else if (job.type === 'helper' || job.type === 'mse') {
    await native.request('cancel', { jobId: id }).catch(() => {});
  } else if (job.type === 'hls-browser' || job.type === 'mux-browser') {
    await callOffscreen('cancel', { jobId: id }).catch(() => {});
  }
  for (const key of Object.keys(job.fetches || {})) await callOffscreen('cancel', { jobId: key }).catch(() => {});
  for (const d of [job.downloadId, ...(job.downloadIds || [])].filter((x) => x != null)) {
    await chrome.downloads.cancel(d).catch(() => {});
  }
  await upsertJob({ id, status: 'canceled' });
}

export async function openJob(id) {
  await ensureLoaded();
  const job = jobs.get(id);
  if (!job) return;
  if (job.downloadId != null && !job.moved && job.type !== 'helper' && job.type !== 'mse') {
    chrome.downloads.show(job.downloadId);
    return;
  }
  if (job.file) await native.request('reveal', { path: job.file }).catch(() => {});
}
