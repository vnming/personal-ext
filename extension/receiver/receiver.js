// Hidden extension frame injected by content/bridge.js. Receives recorded MSE track
// blobs from the page and saves them with chrome.downloads into <subdir>/mse/.
// Requests must carry the one-time token the service worker issued to the bridge.
(() => {
  'use strict';
  const token = location.hash.slice(1);
  const NAME_RE = /^pmt-mse-[a-z0-9]+-(video|audio|track)\d*\.(mp4|m4a|webm|weba)$/;
  let valid = null;

  async function tokenOk(t) {
    if (!t || t !== token) return false;
    if (valid === null) {
      const r = await chrome.runtime.sendMessage({ type: 'mse:verify', token }).catch(() => null);
      valid = !!r?.ok;
    }
    return valid;
  }

  function anchorDownload(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10 * 60e3);
  }

  window.addEventListener('message', async (e) => {
    if (e.source !== window.parent || e.data?.pmt !== 'save') return;
    const { sid, title, files } = e.data;
    const reply = (ok, error) => window.parent.postMessage({ pmtReceiver: 'ack', sid, ok, error }, '*');
    try {
      if (!(await tokenOk(e.data.token))) throw new Error('Token không hợp lệ');
      const list = (files || []).filter((f) => f?.blob instanceof Blob && NAME_RE.test(f.name));
      if (!list.length) throw new Error('Không có track hợp lệ');
      const s = (await chrome.storage.local.get('settings')).settings || {};
      const subdir = String(s.subdir || 'PMT').replace(/[\\/:*?"<>|~%]+/g, ' ').trim() || 'PMT';
      const r = await chrome.runtime.sendMessage({ type: 'mse:register', token, sid, title, files: list.map((f) => ({ name: f.name, kind: f.kind })) });
      if (r?.error) throw new Error(r.error);
      for (const f of list) {
        if (chrome.downloads?.download) {
          const url = URL.createObjectURL(f.blob);
          await chrome.downloads.download({ url, filename: `${subdir}/mse/${f.name}`, conflictAction: 'uniquify', saveAs: false });
          setTimeout(() => URL.revokeObjectURL(url), 10 * 60e3);
        } else {
          anchorDownload(f.blob, f.name);
        }
      }
      reply(true);
    } catch (err) {
      reply(false, String(err?.message || err));
    }
  });

  window.parent.postMessage({ pmtReceiver: 'ready' }, '*');
})();
