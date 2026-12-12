// "Vị trí lưu" (save location) settings block, shared by the popup and the options page.
// The service worker does the work (helper folder picker, path checks); this module only
// renders the current state and sends the user's choice.
import { getSettings, setSettings } from './settings.js';

export const MIN_HELPER = '0.2.0';
const UA = globalThis.navigator?.userAgent || '';
const isEdge = / Edg\//.test(UA);
const BROWSER = isEdge ? 'Edge' : 'Chrome';

/** Compares dotted versions: true when a >= b. */
export function versionAtLeast(a, b) {
  const pa = String(a || '').split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b || '').split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  }
  return true;
}

/** Folder-name rule used for the sub-folder inside Downloads. */
export function cleanSubdir(v) {
  const name = String(v || '')
    .replace(/[\u0000-\u001f<>:"/\\|?*~%]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '');
  return Array.from(name).slice(0, 60).join('').trim() || 'PMT';
}

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

async function send(msg) {
  const r = await chrome.runtime.sendMessage(msg);
  if (r?.error) throw new Error(r.error);
  return r;
}

const CSS = `
.pmt-save { display: flex; flex-direction: column; gap: 6px; }
.pmt-save [hidden] { display: none !important; }
.pmt-save .opt { border: 1px solid var(--line, #e5e7eb); border-radius: 8px; padding: 8px 10px; }
.pmt-save .opt.on { border-color: var(--accent, #0f766e); background: var(--accent-bg, transparent); }
.pmt-save .opt.off { opacity: .65; }
.pmt-save .opt > label { display: flex; gap: 8px; align-items: flex-start; cursor: pointer; }
.pmt-save .opt > label input { margin: 3px 0 0; accent-color: var(--accent, #0f766e); }
.pmt-save .opt b { font-weight: 600; }
.pmt-save .desc { font-size: 12px; color: var(--fg-3, #6b7280); }
.pmt-save .body { margin: 8px 0 0 22px; display: flex; flex-direction: column; gap: 6px; }
.pmt-save .row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.pmt-save .row > span { font-size: 12px; }
.pmt-save .row input[type="text"] {
  flex: 1; min-width: 120px; font: inherit; color: inherit; background: var(--bg, transparent);
  border: 1px solid var(--line, #e5e7eb); border-radius: 6px; padding: 4px 7px;
}
.pmt-save .path {
  font: 12px ui-monospace, Consolas, monospace; word-break: break-all; color: var(--fg, inherit);
  background: var(--bg-2, rgba(127,127,127,.08)); border-radius: 5px; padding: 3px 6px;
}
.pmt-save .msg { font-size: 12px; white-space: normal; }
.pmt-save .msg.err { color: var(--err, #b91c1c); }
.pmt-save .msg.ok { color: var(--ok, #15803d); }
.pmt-save .msg.warn { color: var(--warn-fg, #8a5300); }
.pmt-save .msg:empty { display: none; }
.pmt-save .pmt-btn {
  font: inherit; font-size: 12px; color: inherit; border: 1px solid var(--line, #e5e7eb); background: var(--bg-2, transparent);
  border-radius: 6px; padding: 4px 10px; cursor: pointer; white-space: nowrap;
}
.pmt-save .pmt-btn:hover:not(:disabled) { border-color: var(--accent, #0f766e); }
.pmt-save .pmt-btn.primary { background: var(--accent, #0f766e); border-color: var(--accent, #0f766e); color: #fff; }
.pmt-save .pmt-btn:disabled { opacity: .5; cursor: not-allowed; }
.pmt-save .pmt-link { border: 0; background: none; color: var(--accent, #0f766e); cursor: pointer; padding: 0; font: inherit; font-size: 12px; text-align: left; }
.pmt-save .pmt-link:hover { text-decoration: underline; }
`;

function injectCss() {
  if (document.getElementById('pmt-save-css')) return;
  document.head.append(h('style', { id: 'pmt-save-css' }, CSS));
}

/**
 * Renders the save-location block into `root`.
 * @param {HTMLElement} root
 * @param {{ inPopup?: boolean, onSaved?: () => void }} [opts]
 *   inPopup: the popup closes when the system folder dialog takes focus, so it explains that.
 */
export function mountSaveLocation(root, opts = {}) {
  injectCss();
  const state = { s: null, info: null, picking: false };
  const ids = `pmt-save-${Math.random().toString(36).slice(2, 7)}`;

  const radio = (value) => h('input', { type: 'radio', name: ids, value });
  const r = { downloads: radio('downloads'), ask: radio('ask'), folder: radio('folder') };

  // --- option 1: browser Downloads folder
  const subdir = h('input', { type: 'text', spellcheck: 'false', placeholder: 'PMT', 'aria-label': 'Thư mục con trong Downloads' });
  const dlPath = h('div', { class: 'path' });
  const dlNote = h('div', { class: 'desc' });
  const optDownloads = h(
    'div',
    { class: 'opt' },
    h('label', {}, r.downloads, h('span', {}, h('b', { text: `Thư mục Downloads của ${BROWSER}` }), h('div', { class: 'desc', text: 'Mặc định. Mỗi trang web một thư mục con.' }))),
    h(
      'div',
      { class: 'body', 'data-for': 'downloads' },
      h('div', { class: 'row' }, h('span', { text: 'Thư mục con:' }), subdir),
      h('div', { class: 'row' }, h('span', { text: 'Đang lưu vào:' })),
      dlPath,
      dlNote,
      h('button', { type: 'button', class: 'pmt-link', onclick: () => send({ type: 'save:browserSettings' }).catch(() => {}) }, `Đổi thư mục Downloads của ${BROWSER}…`),
    ),
  );

  // --- option 2: ask every time
  const optAsk = h(
    'div',
    { class: 'opt' },
    h('label', {}, r.ask, h('span', {}, h('b', { text: 'Hỏi nơi lưu mỗi lần tải' }), h('div', { class: 'desc', text: `${BROWSER} mở hộp thoại "Lưu thành" cho từng file.` }))),
    h(
      'div',
      { class: 'body', 'data-for': 'ask' },
      h('div', { class: 'desc', text: 'Không hỏi với: tải nhiều ảnh một lúc, track riêng của video blob (WebM, chế độ dự phòng) và file do helper tải (yt-dlp/ffmpeg). Các file đó vào thư mục Downloads như lựa chọn đầu tiên.' }),
    ),
  );

  // --- option 3: a folder of the user's choice (helper moves files there)
  const dirInput = h('input', { type: 'text', spellcheck: 'false', placeholder: isWin() ? 'Ví dụ: D:\\Video\\PMT' : '/home/ban/Video', 'aria-label': 'Thư mục lưu' });
  const pickBtn = h('button', { type: 'button', class: 'pmt-btn primary' }, 'Chọn thư mục…');
  const useBtn = h('button', { type: 'button', class: 'pmt-btn', hidden: true }, 'Dùng đường dẫn này');
  const folderMsg = h('div', { class: 'msg' });
  const folderNeed = h('div', { class: 'msg warn' });
  const optFolder = h(
    'div',
    { class: 'opt' },
    h('label', {}, r.folder, h('span', {}, h('b', { text: 'Thư mục riêng trên máy' }), h('div', { class: 'desc', text: 'Ổ, thư mục bất kỳ (D:\\, ổ USB, thư mục mạng…). Cần helper.' }))),
    h(
      'div',
      { class: 'body', 'data-for': 'folder' },
      folderNeed,
      h('div', { class: 'row' }, dirInput, pickBtn, useBtn),
      folderMsg,
      h('div', {
        class: 'desc',
        text: `File tải về Downloads trước, xong thì helper chuyển sang thư mục này (mỗi trang web một thư mục con). Danh sách tải của ${BROWSER} sẽ ghi "đã xoá" cho các file đó: bình thường. File do helper tải thì lưu thẳng vào đây.`,
      }),
    ),
  );

  const box = h('div', { class: 'pmt-save' }, optDownloads, optAsk, optFolder);
  root.replaceChildren(box);

  const helperReady = () => !!state.info?.helper?.ok && versionAtLeast(state.info.helper.version, MIN_HELPER);
  const saved = () => opts.onSaved?.();
  const setMsg = (text, cls = '') => {
    folderMsg.className = `msg ${cls}`;
    folderMsg.textContent = text;
  };

  function render() {
    const s = state.s;
    if (!s) return;
    const mode = ['downloads', 'ask', 'folder'].includes(s.saveMode) ? s.saveMode : 'downloads';
    const shown = state.picking ? 'folder' : mode;
    for (const [k, el] of Object.entries(r)) el.checked = k === shown;
    for (const [k, el] of [['downloads', optDownloads], ['ask', optAsk], ['folder', optFolder]]) {
      el.classList.toggle('on', k === shown);
      el.querySelector('.body').hidden = k !== shown;
    }
    if (document.activeElement !== subdir) subdir.value = s.subdir || 'PMT';
    const root = state.info?.downloadsRoot || '';
    const sep = root.includes('/') && !root.includes('\\') ? '/' : '\\';
    dlPath.textContent = `${root || 'Downloads'}${sep}${s.subdir || 'PMT'}${sep}<tên trang web>`;
    dlNote.textContent = root ? '' : 'Đường dẫn đầy đủ hiện ra sau lần tải đầu tiên.';

    if (document.activeElement !== dirInput) dirInput.value = s.saveDir || '';
    dirInput.title = s.saveDir || '';
    useBtn.hidden = !dirInput.value.trim() || dirInput.value.trim() === (s.saveDir || '');
    const ready = helperReady();
    optFolder.classList.toggle('off', !!state.info && !ready && mode !== 'folder');
    pickBtn.disabled = !ready || state.picking;
    useBtn.disabled = !ready;
    if (!state.info) folderNeed.textContent = '';
    else if (!state.info.helper.ok) {
      folderNeed.textContent = mode === 'folder' ? 'Helper không chạy: file đang nằm lại trong thư mục Downloads. Cài/kiểm tra lại helper trong trang Cài đặt.' : 'Cần cài helper (helper\\install.cmd) để dùng lựa chọn này.';
    } else if (!ready) {
      folderNeed.textContent = `Helper ${state.info.helper.version || ''} quá cũ, cần ${MIN_HELPER}+. Chạy lại helper\\install.cmd.`;
    } else folderNeed.textContent = '';
    pickBtn.textContent = state.picking ? 'Đang mở hộp thoại…' : s.saveDir ? 'Đổi…' : 'Chọn thư mục…';
  }

  async function refresh() {
    const [s, info] = await Promise.all([getSettings(), send({ type: 'save:info' }).catch(() => null)]);
    state.s = s;
    state.info = info;
    render();
  }

  async function pick() {
    if (state.picking) return;
    state.picking = true;
    setMsg(opts.inPopup ? 'Đang mở hộp thoại chọn thư mục. Popup sẽ tự đóng; chọn xong, mở lại PMT để xem.' : 'Đang mở hộp thoại chọn thư mục (có thể nằm sau cửa sổ trình duyệt)…');
    render();
    if (opts.inPopup) await chrome.storage.session.set({ popupOpenTab: { tab: 'settings', at: Date.now() } }).catch(() => {});
    try {
      const res = await send({ type: 'save:pick' });
      if (res?.canceled) setMsg('Đã huỷ chọn thư mục.');
      else {
        setMsg(`Đã lưu: file mới sẽ vào ${res.path}`, 'ok');
        saved();
      }
    } catch (e) {
      setMsg(e.message, 'err');
    }
    state.picking = false;
    await refresh();
  }

  async function useTyped() {
    const dir = dirInput.value.trim();
    if (!dir) return;
    useBtn.disabled = true;
    try {
      const res = await send({ type: 'save:setDir', dir });
      dirInput.value = res.path;
      setMsg(`Đã lưu: file mới sẽ vào ${res.path}`, 'ok');
      saved();
    } catch (e) {
      setMsg(e.message, 'err');
    }
    await refresh();
  }

  async function chooseMode(mode) {
    setMsg('');
    if (mode === 'folder') {
      if (!helperReady()) {
        render();
        setMsg(folderNeed.textContent || 'Cần helper.', 'err');
        return;
      }
      // Nothing chosen yet: the saved mode stays as it is until a folder is picked.
      if (!state.s.saveDir) return pick();
    }
    await setSettings({ saveMode: mode });
    saved();
    await refresh();
  }

  for (const [mode, el] of Object.entries(r)) el.addEventListener('change', () => el.checked && chooseMode(mode));
  subdir.addEventListener('change', async () => {
    subdir.value = cleanSubdir(subdir.value);
    await setSettings({ subdir: subdir.value });
    saved();
  });
  dirInput.addEventListener('input', render);
  dirInput.addEventListener('keydown', (e) => e.key === 'Enter' && useTyped());
  useBtn.addEventListener('click', useTyped);
  pickBtn.addEventListener('click', pick);

  const onStore = (ch, area) => {
    if (area === 'local' && (ch.settings || ch.downloadsRoot)) refresh();
  };
  chrome.storage.onChanged.addListener(onStore);
  refresh();
  return { refresh, destroy: () => chrome.storage.onChanged.removeListener(onStore) };
}

function isWin() {
  return /Windows/.test(UA);
}
