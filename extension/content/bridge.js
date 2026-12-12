// PMT bridge. Isolated-world content script: relays messages between the page hook
// (content/hook.js, MAIN world) and the service worker, and hands the media data of a
// saved "blob:" video to the extension's receiver frame, which builds the file and saves
// it through chrome.downloads.
(() => {
  'use strict';
  if (globalThis.__pmtBridge) return;
  globalThis.__pmtBridge = true;

  const TAG = '__pmt__';
  const requested = new Map(); // gid -> time the service worker asked for this download
  const delivering = new Set(); // gids whose data is being saved by the receiver frame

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

  /** Sends the tracks to the receiver frame; resolves when the file is handed to chrome.downloads. */
  async function viaReceiver(msg) {
    const { f, token, origin } = await ensureFrame();
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        window.removeEventListener('message', onMsg);
        reject(new Error('receiver no ack'));
      }, 30 * 60e3);
      function onMsg(e) {
        if (e.source !== f.contentWindow || e.data?.pmtReceiver !== 'ack' || e.data.gid !== msg.gid) return;
        clearTimeout(timer);
        window.removeEventListener('message', onMsg);
        if (e.data.ok) resolve();
        else reject(Object.assign(new Error(e.data.error || 'receiver error'), { handled: !!e.data.handled }));
      }
      window.addEventListener('message', onMsg);
      f.contentWindow.postMessage({ ...msg, pmt: 'grab', token }, origin);
    });
  }

  // Strict-CSP pages may block the extension frame: save the raw tracks from the page instead
  // (no reordering; the service worker joins video + audio with ffmpeg when the helper is there).
  async function fallbackDownload(gid, title, tracks) {
    const sid = Math.random().toString(36).slice(2, 10);
    const files = [];
    tracks.forEach((t, i) => {
      const g = t.gens.reduce((a, b) => (b.bytes > a.bytes ? b : a));
      const ext = t.container === 'webm' ? (t.kind === 'audio' ? 'weba' : 'webm') : t.kind === 'audio' ? 'm4a' : 'mp4';
      files.push({ name: `pmt-mse-${sid}-${t.kind}${i}.${ext}`, kind: t.kind, blob: new Blob([g.init, g.data], { type: t.mime.split(';')[0] || 'application/octet-stream' }) });
    });
    await send({ type: 'mse:register', sid, title, jobId: gid, files: files.map((f) => ({ name: f.name, kind: f.kind })) });
    for (const f of files) {
      const url = URL.createObjectURL(f.blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = f.name;
      a.style.display = 'none';
      (document.body || document.documentElement).appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30 * 60e3);
    }
    toast('PMT: đã lưu bằng chế độ dự phòng (thư mục Downloads). Nếu Chrome hỏi "tải nhiều tệp", hãy chọn Cho phép.');
  }

  async function deliverGrab(data) {
    const gid = String(data.gid || '');
    const at = requested.get(gid);
    if (!at || Date.now() - at > 6 * 3600e3) return; // only answers a download PMT started
    requested.delete(gid);
    const tracks = (Array.isArray(data.tracks) ? data.tracks : [])
      .slice(0, 4)
      .map((t) => ({
        kind: ['video', 'audio', 'track'].includes(t?.kind) ? t.kind : 'track',
        mime: String(t?.mime || ''),
        container: t?.container === 'webm' ? 'webm' : 'mp4',
        gens: (Array.isArray(t?.gens) ? t.gens : []).filter((g) => g && g.init instanceof Uint8Array && g.data instanceof Blob).map((g) => ({ init: g.init, data: g.data, bytes: Number(g.bytes) || g.data.size })),
      }))
      .filter((t) => t.gens.length);
    if (!tracks.length) return;
    const title = String(data.title || document.title || '').slice(0, 200);
    delivering.add(gid);
    try {
      await viaReceiver({ gid, title, note: String(data.note || '').slice(0, 300), tracks });
    } catch (e) {
      if (e.handled) return; // the receiver already reported the error to the service worker
      await fallbackDownload(gid, title, tracks).catch((err) => send({ type: 'page:grab', gid, state: 'error', error: String(err?.message || err) }));
    } finally {
      delivering.delete(gid);
    }
  }

  // The page is going away: downloads it was running cannot finish.
  window.addEventListener('pagehide', () => {
    for (const gid of new Set([...requested.keys(), ...delivering])) {
      send({ type: 'page:grab', gid, state: 'error', error: 'Trang đã đóng, tải lại hoặc chuyển sang trang khác trước khi tải xong.' });
    }
    requested.clear();
  });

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
      case 'grab': {
        const gid = String(data.gid || '');
        if (!requested.has(gid) && data.state !== 'error' && data.state !== 'canceled') break;
        if (data.state === 'error' || data.state === 'canceled') requested.delete(gid);
        send({
          type: 'page:grab',
          gid,
          state: String(data.state || ''),
          covered: Number(data.covered) || 0,
          duration: Number(data.duration) || 0,
          bytes: Number(data.bytes) || 0,
          error: String(data.error || '').slice(0, 300),
          note: String(data.note || '').slice(0, 300),
        });
        if (data.state === 'error') toast(`PMT: ${String(data.error || 'lỗi').slice(0, 200)}`, true);
        break;
      }
      case 'grab-data':
        deliverGrab(data);
        break;
    }
  });

  // ------------------------------------------------------------ worker -> page
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type !== 'mse-cmd') return false;
    if (msg.cmd === 'grab') {
      requested.set(String(msg.gid), Date.now());
      toast('PMT: đang tải video. Video tạm dừng trong lúc tải; đừng tua hay phát cho đến khi xong.');
    }
    window.postMessage({ [TAG]: 'b2p', cmd: msg.cmd, msId: msg.msId, gid: msg.gid, title: msg.title }, '*');
    sendResponse({ ok: true });
    return false;
  });
})();
