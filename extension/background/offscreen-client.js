// Manages the single offscreen document (Blob URLs, canvas stitching, HLS assembly).
const URL_PATH = 'offscreen/offscreen.html';
let creating = null;

export async function ensureOffscreen() {
  const url = chrome.runtime.getURL(URL_PATH);
  const ctx = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [url] });
  if (ctx.length) return;
  if (!creating) {
    creating = chrome.offscreen
      .createDocument({
        url: URL_PATH,
        reasons: ['BLOBS', 'DOM_PARSER'],
        justification: 'Ghép ảnh chụp màn hình, ghép đoạn video HLS và tạo Blob URL để tải về.',
      })
      .finally(() => {
        creating = null;
      });
  }
  await creating;
}

export async function closeOffscreen() {
  try {
    await chrome.offscreen.closeDocument();
  } catch {}
}

/** Sends a request to the offscreen document and waits for its reply. */
export async function callOffscreen(type, data = {}) {
  await ensureOffscreen();
  const res = await chrome.runtime.sendMessage({ target: 'offscreen', type, ...data });
  if (res?.error) throw new Error(res.error);
  return res;
}
