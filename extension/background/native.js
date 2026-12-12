// Native Messaging client for the local helper (helper/host.js, host name com.pmt.helper).
// The port stays open while helper jobs run; an open native port also keeps the
// service worker alive (Chrome 105+). It is closed after a short idle period.
// The last helper status is kept in chrome.storage.local, so the popup can show it at
// once: starting the helper to check it takes a few seconds.

export const HOST_NAME = 'com.pmt.helper';

let port = null;
let seq = 0;
const pending = new Map();
const listeners = new Set();
let status = { ok: false, checked: 0, error: '' };
let activeJobs = 0;
let idleTimer = null;
let inflight = null;
const statusListeners = new Set();
const STORE_KEY = 'helperStatus';

// Status of the previous check (also from before a restart of the worker or browser).
const restored = chrome.storage.local
  .get(STORE_KEY)
  .then((r) => {
    const s = r?.[STORE_KEY];
    if (!status.checked && s?.checked) status = s;
  })
  .catch(() => {});

const visible = (s) => JSON.stringify([s.ok, s.error, s.version, s.ytdlp, s.ffmpeg]);

function setStatus(next) {
  const changed = visible(next) !== visible(status);
  status = next;
  chrome.storage.local.set({ [STORE_KEY]: next }).catch(() => {});
  if (changed) for (const fn of statusListeners) fn(next);
}

function friendlyError(msg) {
  if (/not found/i.test(msg)) return 'Chưa cài helper (chạy helper\\install.cmd).';
  if (/forbidden/i.test(msg)) return 'Helper chưa cho phép extension này (chạy lại install.cmd).';
  if (/exited/i.test(msg)) return 'Helper thoát bất thường (kiểm tra Node.js).';
  return msg;
}

function connect() {
  if (port) return port;
  port = chrome.runtime.connectNative(HOST_NAME);
  port.onMessage.addListener((msg) => {
    if (msg?.type === 'result') {
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.ok) p.resolve(msg.data);
      else p.reject(new Error(msg.error || 'Lỗi helper'));
    } else if (msg?.type === 'job') {
      for (const fn of listeners) fn(msg);
    }
    scheduleIdle();
  });
  port.onDisconnect.addListener(() => {
    const err = friendlyError(chrome.runtime.lastError?.message || 'Helper đã ngắt kết nối');
    port = null;
    for (const p of pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(err));
    }
    pending.clear();
    setStatus({ ok: false, checked: Date.now(), error: err });
    for (const fn of listeners) fn({ type: 'disconnect', error: err });
  });
  return port;
}

function scheduleIdle() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (port && pending.size === 0 && activeJobs === 0) {
      try {
        port.disconnect();
      } catch {}
      port = null;
    }
  }, 30000);
}

export function request(cmd, payload = {}, timeout = 20000) {
  return new Promise((resolve, reject) => {
    let p;
    try {
      p = connect();
    } catch (e) {
      reject(new Error(friendlyError(e.message)));
      return;
    }
    const id = ++seq;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('Helper không phản hồi (quá thời gian).'));
    }, timeout);
    pending.set(id, { resolve, reject, timer });
    try {
      p.postMessage({ id, cmd, ...payload });
    } catch (e) {
      clearTimeout(timer);
      pending.delete(id);
      reject(new Error(friendlyError(e.message)));
    }
  });
}

/** Checks the helper (cached for 30 s; one check at a time). */
export async function ping(force = false) {
  if (!force && status.checked && Date.now() - status.checked < 30000) return status;
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const d = await request('ping', {}, 6000);
      setStatus({ ok: true, checked: Date.now(), error: '', ...d });
    } catch (e) {
      setStatus({ ok: false, checked: Date.now(), error: e.message });
    }
    return status;
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}

/**
 * Last known status without waiting for the helper; a stale one is checked again in the
 * background (onStatus reports a change). Null before the very first check.
 */
export async function current() {
  await restored;
  if (!status.checked || Date.now() - status.checked >= 30000) ping().catch(() => {});
  return status.checked ? status : null;
}

export function getStatus() {
  return status;
}

/** Called with the new status when what it says changes (ok, error, versions). */
export function onStatus(fn) {
  statusListeners.add(fn);
}

export function onHelperEvent(fn) {
  listeners.add(fn);
}

export function setActiveJobs(n) {
  activeJobs = n;
  scheduleIdle();
}
