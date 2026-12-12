// Hidden extension frame injected by content/bridge.js. Receives the media data of a
// "blob:" video from the page, builds one MP4 from it (lib/fmp4.js) and saves the file
// with chrome.downloads. WebM tracks cannot be rebuilt here: they are saved as separate
// files into <subdir>/mse/ and joined by the helper. Requests must carry the one-time
// token the service worker issued to the bridge.
import { assembleMp4 } from '../lib/fmp4.js';

const token = location.hash.slice(1);
let valid = null;

async function tokenOk(t) {
  if (!t || t !== token) return false;
  if (valid === null) {
    const r = await chrome.runtime.sendMessage({ type: 'mse:verify', token }).catch(() => null);
    valid = !!r?.ok;
  }
  return valid;
}

async function ask(msg) {
  const r = await chrome.runtime.sendMessage({ ...msg, token });
  if (r?.error) throw new Error(r.error);
  return r || {};
}

/** Revokes a Blob URL once its download has ended (or after an hour). */
function revokeWhenDone(url, downloadId) {
  const done = () => {
    chrome.downloads.onChanged.removeListener(onChanged);
    clearTimeout(timer);
    URL.revokeObjectURL(url);
  };
  function onChanged(d) {
    if (d.id === downloadId && (d.state?.current === 'complete' || d.state?.current === 'interrupted')) done();
  }
  const timer = setTimeout(done, 60 * 60e3);
  chrome.downloads.onChanged.addListener(onChanged);
}

async function saveMp4(gid, title, note, tracks) {
  const out = await assembleMp4(tracks.map((t) => ({ kind: t.kind, gens: t.gens.map((g) => ({ init: g.init, data: g.data })) })));
  const blob = new Blob(out.parts, { type: out.ext === 'm4a' ? 'audio/mp4' : 'video/mp4' });
  const { filename, saveAs } = await ask({ type: 'grab:file', gid, ext: out.ext, duration: out.duration, covered: out.covered, gaps: out.gaps, size: blob.size, note });
  const url = URL.createObjectURL(blob);
  let downloadId;
  try {
    downloadId = await chrome.downloads.download({ url, filename, saveAs: !!saveAs, conflictAction: 'uniquify' });
  } catch (e) {
    URL.revokeObjectURL(url);
    throw e;
  }
  revokeWhenDone(url, downloadId);
  await ask({ type: 'grab:download', gid, downloadId, filename });
}

async function saveTracks(gid, title, tracks) {
  const s = (await chrome.storage.local.get('settings')).settings || {};
  const subdir = String(s.subdir || 'PMT').replace(/[\\/:*?"<>|~%]+/g, ' ').trim() || 'PMT';
  const sid = Math.random().toString(36).slice(2, 10);
  const files = tracks.map((t, i) => {
    const g = t.gens.reduce((a, b) => (b.bytes > a.bytes ? b : a));
    const ext = t.container === 'webm' ? (t.kind === 'audio' ? 'weba' : 'webm') : t.kind === 'audio' ? 'm4a' : 'mp4';
    return { name: `pmt-mse-${sid}-${t.kind}${i}.${ext}`, kind: t.kind, blob: new Blob([g.init, g.data]) };
  });
  await ask({ type: 'mse:register', sid, title, jobId: gid, files: files.map((f) => ({ name: f.name, kind: f.kind })) });
  for (const f of files) {
    const url = URL.createObjectURL(f.blob);
    const id = await chrome.downloads.download({ url, filename: `${subdir}/mse/${f.name}`, conflictAction: 'uniquify', saveAs: false });
    revokeWhenDone(url, id);
  }
}

window.addEventListener('message', async (e) => {
  if (e.source !== window.parent || e.data?.pmt !== 'grab') return;
  const { gid, title, note, tracks } = e.data;
  const reply = (ok, error) => window.parent.postMessage({ pmtReceiver: 'ack', gid, ok, error, handled: !ok }, '*');
  if (!(await tokenOk(e.data.token))) {
    window.parent.postMessage({ pmtReceiver: 'ack', gid, ok: false, error: 'Token không hợp lệ' }, '*');
    return;
  }
  try {
    const list = (Array.isArray(tracks) ? tracks : []).filter((t) => t?.gens?.length);
    if (!list.length) throw new Error('Không có dữ liệu video nào.');
    if (list.every((t) => t.container === 'mp4')) await saveMp4(gid, title, note, list);
    else await saveTracks(gid, title, list);
    reply(true);
  } catch (err) {
    const msg = String(err?.message || err);
    const canceled = /cancel/i.test(msg);
    await chrome.runtime.sendMessage({ type: 'grab:failed', token, gid, canceled, error: canceled ? '' : msg }).catch(() => {});
    reply(false, msg);
  }
});

window.parent.postMessage({ pmtReceiver: 'ready' }, '*');
