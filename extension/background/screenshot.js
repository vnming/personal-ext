// Screenshots: visible area, selected region, full page (scroll + stitch, or CDP).
import { sleep } from '../lib/util.js';
import { getSettings } from '../lib/settings.js';
import { callOffscreen } from './offscreen-client.js';
import { buildPath, saveGenerated } from './jobs.js';

const CAPTURE_GAP_MS = 600; // captureVisibleTab is limited to 2 calls per second
const MAX_TILES = 80;
const MAX_HEIGHT_CSS = 60000;

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function baseName(tab) {
  const t = (tab.title || '').trim().slice(0, 80) || new URL(tab.url).hostname;
  return `${t} ${stamp()}`;
}

async function saveUrl(url, name, title) {
  const filename = await buildPath('screenshots', name, 'png');
  await saveGenerated({ url, filename, kind: 'screenshot', title });
}

async function saveDataUrl(dataUrl, name, title) {
  const { url } = await callOffscreen('to-blob', { dataUrl });
  await saveUrl(url, name, title);
}

export async function flash(tabId, text, isError = false) {
  await chrome.scripting
    .executeScript({
      target: { tabId },
      args: [text, isError],
      func: (msg, err) => {
        const el = document.createElement('div');
        el.textContent = msg;
        el.style.cssText = `position:fixed;z-index:2147483647;left:50%;top:16px;transform:translateX(-50%);padding:8px 14px;border-radius:8px;font:13px/1.4 system-ui,sans-serif;color:#fff;background:${err ? '#b91c1c' : '#0f766e'};box-shadow:0 4px 16px rgba(0,0,0,.25);pointer-events:none`;
        document.documentElement.appendChild(el);
        setTimeout(() => el.remove(), 2600);
      },
    })
    .catch(() => {});
}

export async function captureVisible(tab) {
  const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  await saveDataUrl(dataUrl, baseName(tab), 'Ảnh chụp vùng nhìn thấy');
}

export async function startRegion(tab) {
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content/region.js'] });
}

export async function finishRegion(tab, rect, dpr) {
  await sleep(80);
  const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  const { url } = await callOffscreen('crop', { dataUrl, rect, dpr });
  await saveUrl(url, baseName(tab), 'Ảnh chụp vùng chọn');
}

export async function captureFull(tab) {
  const s = await getSettings();
  try {
    if (s.screenshotMethod === 'cdp' && (await chrome.permissions.contains({ permissions: ['debugger'] }))) {
      await captureFullCdp(tab);
    } else {
      await captureFullStitch(tab);
    }
  } catch (e) {
    console.warn('[PMT] full screenshot failed', e);
    await flash(tab.id, `PMT: chụp toàn trang lỗi – ${e.message}`, true);
    throw e;
  }
}

async function captureFullStitch(tab) {
  const target = { tabId: tab.id };
  const exec = async (func, ...args) => (await chrome.scripting.executeScript({ target, func, args }))[0]?.result;
  await chrome.scripting.executeScript({ target, files: ['content/capture.js'] });
  const info = await exec(() => window.__pmtCap.prepare());
  if (!info) throw new Error('Không chuẩn bị được trang.');
  const totalH = Math.min(info.totalH, MAX_HEIGHT_CSS);
  let session = null;
  let lastCapture = 0;
  let bottom = 0;
  try {
    session = (await callOffscreen('stitch-begin', { width: info.vw, height: totalH, dpr: info.dpr })).session;
    let y = 0;
    for (let i = 0; i < MAX_TILES; i++) {
      const actualY = await exec((yy, first) => window.__pmtCap.scrollTo(yy, first), y, i === 0);
      await sleep(Math.max(0, CAPTURE_GAP_MS - (Date.now() - lastCapture)));
      const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
      lastCapture = Date.now();
      await callOffscreen('stitch-tile', { session, dataUrl, y: actualY });
      bottom = actualY + info.vh;
      if (bottom >= totalH - 1 || actualY + 1 < y) break;
      y = actualY + info.vh;
    }
  } finally {
    await exec(() => window.__pmtCap.restore()).catch(() => {});
  }
  const { urls } = await callOffscreen('stitch-end', { session, height: Math.min(bottom, totalH) });
  const name = baseName(tab);
  for (let i = 0; i < urls.length; i++) {
    await saveUrl(urls[i], urls.length > 1 ? `${name} (${i + 1})` : name, 'Ảnh chụp toàn trang');
  }
  await flash(tab.id, urls.length > 1 ? `PMT: đã lưu ${urls.length} ảnh (trang quá dài nên chia phần).` : 'PMT: đã lưu ảnh chụp toàn trang.');
}

async function captureFullCdp(tab) {
  const target = { tabId: tab.id };
  await chrome.debugger.attach(target, '1.3');
  try {
    const m = await chrome.debugger.sendCommand(target, 'Page.getLayoutMetrics');
    const size = m.cssContentSize || m.contentSize;
    const width = Math.ceil(size.width);
    const height = Math.min(Math.ceil(size.height), 16384);
    const r = await chrome.debugger.sendCommand(target, 'Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: true,
      fromSurface: true,
      clip: { x: 0, y: 0, width, height, scale: 1 },
    });
    await saveDataUrl(`data:image/png;base64,${r.data}`, baseName(tab), 'Ảnh chụp toàn trang (CDP)');
  } finally {
    await chrome.debugger.detach(target).catch(() => {});
  }
  await flash(tab.id, 'PMT: đã lưu ảnh chụp toàn trang.');
}
