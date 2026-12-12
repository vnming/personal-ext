import { DEFAULTS, getSettings, setSettings } from '../lib/settings.js';
import { mountSaveLocation, versionAtLeast, MIN_HELPER } from '../lib/save-ui.js';

const $ = (s) => document.querySelector(s);
const FIELDS = Object.keys(DEFAULTS);
let savedTimer = null;
let saveUi = null;

function showSaved() {
  $('#saved').hidden = false;
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => ($('#saved').hidden = true), 1500);
}

async function renderHelper(force = false) {
  const box = $('#helperStatus');
  box.textContent = 'Đang kiểm tra…';
  box.className = 'status';
  const st = await chrome.runtime.sendMessage({ type: force ? 'helper:recheck' : 'helper:status' }).catch((e) => ({ ok: false, error: e.message }));
  if (st?.ok) {
    box.className = 'status ok';
    box.replaceChildren(
      `Đã kết nối helper ${st.version || ''}. `,
      Object.assign(document.createElement('br')),
      `yt-dlp: ${st.ytdlp || 'KHÔNG CÓ'} · ffmpeg: ${st.ffmpeg || 'KHÔNG CÓ'}`,
      versionAtLeast(st.version, MIN_HELPER) ? '' : Object.assign(document.createElement('br')),
      versionAtLeast(st.version, MIN_HELPER) ? '' : `Helper cũ: chạy lại helper\\install.cmd để dùng "Thư mục riêng trên máy".`,
    );
    if (!st.ytdlp || !st.ffmpeg) box.className = 'status bad';
    $('#helperHow').open = !st.ytdlp || !st.ffmpeg;
  } else {
    box.className = 'status bad';
    box.textContent = `Chưa kết nối helper: ${st?.error || 'không rõ'}. Không có helper vẫn dùng được: tải file trực tiếp, HLS không mã hoá, ảnh, video dạng blob (MSE), chụp màn hình.`;
    $('#helperHow').open = true;
  }
  saveUi?.refresh();
}

async function init() {
  const s = await getSettings();
  for (const k of FIELDS) {
    const el = document.getElementById(k);
    if (!el) continue;
    if (el.type === 'checkbox') el.checked = !!s[k];
    else el.value = s[k];
    el.addEventListener('change', async () => {
      let v = el.type === 'checkbox' ? el.checked : el.value;
      if (el.type === 'number' || k === 'maxHeight') v = Number(v) || 0;
      if (k === 'screenshotMethod' && v === 'cdp') {
        const granted = await chrome.permissions.request({ permissions: ['debugger'] }).catch(() => false);
        if (!granted) {
          el.value = 'stitch';
          v = 'stitch';
        }
      }
      await setSettings({ [k]: v });
      showSaved();
    });
  }
  saveUi = mountSaveLocation($('#saveLocation'), { onSaved: showSaved });
  if (location.hash === '#save') $('#save').scrollIntoView();
  $('#extId').textContent = chrome.runtime.id;
  $('#copyId').addEventListener('click', () => navigator.clipboard.writeText(chrome.runtime.id));
  $('#recheck').addEventListener('click', () => renderHelper(true));
  $('#shortcuts').addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));
  renderHelper(false);
}

init();
