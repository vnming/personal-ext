// PMT bridge. Isolated-world content script: relays messages between the page hook
// (content/hook.js, MAIN world) and the service worker, and hands recorded MSE blobs
// to the extension's receiver frame so they are saved through chrome.downloads.
(() => {
  'use strict';
  if (globalThis.__pmtBridge) return;
  globalThis.__pmtBridge = true;

  const TAG = '__pmt__';
  const NAME_RE = /^pmt-mse-[a-z0-9]+-(video|audio|track)\d*\.(mp4|m4a|webm|weba)$/;
  let saveRequestedAt = 0;

  const send = (msg) => {
    try {
      return chrome.runtime.sendMessage(msg).catch(() => null);
    } catch {
      return Promise.resolve(null); // extension reloaded: context invalidated
    }
  };

  function toast(text, isError = false) {
    const host = document.createElement('pmt-toast');
    const root = host.attachShadow({ mode: 'closed' });
    const box = document.createElement('div');
    box.textContent = text;
    box.style.cssText = `position:fixed;z-index:2147483647;left:50%;top:16px;transform:translateX(-50%);max-width:80vw;padding:8px 14px;border-radius:8px;font:13px/1.4 system-ui,sans-serif;color:#fff;background:${isError ? '#b91c1c' : '#0f766e'};box-shadow:0 4px 16px rgba(0,0,0,.25)`;
    root.appendChild(box);
    (document.body || document.documentElement).appendChild(host);
    setTimeout(() => host.remove(), 3500);
  }

  // ------------------------------------------------------------ receiver frame
  let framePromise = null;

  function ensureFrame() {
    if (framePromise) return framePromise;
    framePromise = (async () => {
      const r = await send({ type: 'mse:token' });
      if (!r?.token) throw new Error('no token');
      const host = document.createElement('pmt-receiver');
      host.style.cssText = 'all:initial;position:fixed;left:0;top:0;width:0;height:0;overflow:hidden;';
      const root = host.attachShadow({ mode: 'closed' });
      const f = document.createElement('iframe');
      f.src = `${chrome.runtime.getURL('receiver/receiver.html')}#${r.token}`;
      f.style.cssText = 'width:0;height:0;border:0;display:block;';
      root.appendChild(f);
      (document.body || document.documentElement).appendChild(host);
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          window.removeEventListener('message', onMsg);
          host.remove();
          reject(new Error('receiver timeout'));
        }, 5000);
        function onMsg(e) {
          if (e.source === f.contentWindow && e.data?.pmtReceiver === 'ready') {
            clearTimeout(timer);
            window.removeEventListener('message', onMsg);
            resolve();
          }
        }
        window.addEventListener('message', onMsg);
      });
      return { f, token: r.token, origin: new URL(f.src).origin };
    })();
    framePromise.catch(() => {
      framePromise = null;
    });
    return framePromise;
  }

  async function viaReceiver(sid, title, files) {
    const { f, token, origin } = await ensureFrame();
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        window.removeEventListener('message', onMsg);
        reject(new Error('receiver no ack'));
      }, 20000);
      function onMsg(e) {
        if (e.source !== f.contentWindow || e.data?.pmtReceiver !== 'ack' || e.data.sid !== sid) return;
        clearTimeout(timer);
        window.removeEventListener('message', onMsg);
        if (e.data.ok) resolve();
        else reject(new Error(e.data.error || 'receiver error'));
      }
      window.addEventListener('message', onMsg);
      f.contentWindow.postMessage({ pmt: 'save', token, sid, title, files }, origin);
    });
  }

  // Strict-CSP pages may block the extension frame: download from the page instead.
  async function fallbackDownload(sid, title, files) {
    await send({ type: 'mse:register', sid, title, files: files.map((f) => ({ name: f.name, kind: f.kind })) });
    for (const f of files) {
      const url = URL.createObjectURL(f.blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = f.name;
      a.style.display = 'none';
      (document.body || document.documentElement).appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 180000);
    }
    toast('PMT: đã lưu bằng chế độ dự phòng (thư mục Downloads). Nếu Chrome hỏi "tải nhiều tệp", hãy chọn Cho phép.');
  }

  async function deliver(data) {
    if (!saveRequestedAt || Date.now() - saveRequestedAt > 15000) return; // only answers our own "save"
    saveRequestedAt = 0;
    const files = (data.files || [])
      .filter((f) => f && f.blob instanceof Blob && NAME_RE.test(f.name))
      .map((f) => ({ name: f.name, kind: f.kind, mime: String(f.mime || ''), blob: f.blob }));
    if (!files.length) return;
    const title = String(data.title || document.title || '').slice(0, 200);
    const sid = String(data.sid || '').replace(/[^a-z0-9]/g, '');
    try {
      await viaReceiver(sid, title, files);
      toast(`PMT: đang lưu ${files.length} track…`);
    } catch {
      await fallbackDownload(sid, title, files);
    }
  }

  // ------------------------------------------------------------ page -> worker
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== window || !d || d[TAG] !== 'p2b') return;
    const data = d.data || {};
    switch (d.type) {
      case 'url':
        send({ type: 'page:url', url: String(data.url || ''), kind: data.kind === 'dash' ? 'dash' : 'hls' });
        break;
      case 'playlist':
        send({ type: 'page:playlist', text: String(data.text || '').slice(0, 400000), kind: data.kind === 'dash' ? 'dash' : 'hls', base: String(data.base || location.href) });
        break;
      case 'mse':
        send({ type: 'page:mse', sessions: Array.isArray(data.sessions) ? data.sessions.slice(0, 20) : [] });
        break;
      case 'drm':
        send({ type: 'page:drm', keySystem: String(data.keySystem || 'EME').slice(0, 80) });
        break;
      case 'social': {
        const records = Array.isArray(data.records) ? data.records.slice(0, 40) : [];
        if (records.length) send({ type: 'page:social', platform: String(data.platform || '').slice(0, 4), records });
        break;
      }
      case 'mse-blobs':
        deliver(data);
        break;
      case 'mse-error':
        toast(`PMT: ${String(data.error || 'lỗi').slice(0, 200)}`, true);
        break;
    }
  });

  // ------------------------------------------------------------ worker -> page
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type !== 'mse-cmd') return false;
    if (msg.cmd === 'save') saveRequestedAt = Date.now();
    window.postMessage({ [TAG]: 'b2p', cmd: msg.cmd, msId: msg.msId, rate: msg.rate, title: msg.title }, '*');
    sendResponse({ ok: true });
    return false;
  });
})();
