// Region screenshot: drag a rectangle over the page, then the worker captures and crops.
(() => {
  if (window.__pmtRegionActive) return;
  window.__pmtRegionActive = true;

  const host = document.createElement('pmt-region');
  host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `
    <style>
      .ov{position:fixed;inset:0;cursor:crosshair;background:rgba(15,23,42,.28)}
      .ov.drag{background:transparent}
      .box{position:fixed;display:none;outline:2px solid #fff;box-shadow:0 0 0 1px #0f766e,0 0 0 100vmax rgba(15,23,42,.42)}
      .size{position:absolute;right:0;bottom:-24px;padding:2px 6px;border-radius:4px;font:12px/1.4 system-ui,sans-serif;color:#fff;background:#0f766e;white-space:nowrap}
      .hint{position:fixed;left:50%;top:14px;transform:translateX(-50%);padding:6px 12px;border-radius:8px;font:13px/1.4 system-ui,sans-serif;color:#fff;background:rgba(15,23,42,.88);pointer-events:none}
    </style>
    <div class="ov"></div>
    <div class="box"><span class="size"></span></div>
    <div class="hint">Kéo để chọn vùng cần chụp · Esc để huỷ</div>`;
  const ov = root.querySelector('.ov');
  const box = root.querySelector('.box');
  const size = root.querySelector('.size');
  const hint = root.querySelector('.hint');
  let start = null;
  let rect = null;

  const cleanup = () => {
    host.remove();
    window.removeEventListener('keydown', onKey, true);
    window.__pmtRegionActive = false;
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cleanup();
    }
  };

  ov.addEventListener('mousedown', (e) => {
    e.preventDefault();
    start = { x: e.clientX, y: e.clientY };
    ov.classList.add('drag');
    hint.style.display = 'none';
    box.style.display = 'block';
  });
  ov.addEventListener('mousemove', (e) => {
    if (!start) return;
    const x = Math.min(start.x, e.clientX);
    const y = Math.min(start.y, e.clientY);
    const w = Math.abs(e.clientX - start.x);
    const h = Math.abs(e.clientY - start.y);
    rect = { x, y, w, h };
    Object.assign(box.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
    size.textContent = `${Math.round(w)} × ${Math.round(h)}`;
  });
  ov.addEventListener('mouseup', async () => {
    if (!start) return;
    start = null;
    const r = rect;
    cleanup();
    if (!r || r.w < 4 || r.h < 4) return;
    await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
    chrome.runtime.sendMessage({ type: 'region:selected', rect: r, dpr: window.devicePixelRatio || 1 }).catch(() => {});
  });
  window.addEventListener('keydown', onKey, true);
  document.documentElement.appendChild(host);
})();
