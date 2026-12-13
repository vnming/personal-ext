// PMT button on YouTube's player (watch pages, Shorts, embedded players): "Tải xuống" opens
// a menu of the video's qualities (MP4 by height, MP3, M4A) with their sizes; a click
// downloads that one with yt-dlp through the PMT helper and the button shows the progress.
// The list comes from the service worker (background/youtube.js), which asks the helper.
(() => {
  'use strict';
  if (window.__pmtYt) return;
  window.__pmtYt = true;

  const ID = /^[\w-]{11}$/;
  const STOP = ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend', 'keydown', 'keyup', 'keypress', 'contextmenu'];
  const ICON_DL = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg>';

  /** Video id of this page: /watch?v=, /shorts/, /embed/, /live/. */
  function videoId() {
    const p = location.pathname;
    const id = p === '/watch' ? new URLSearchParams(location.search).get('v') || '' : /^\/(?:shorts|embed|live|v)\/([\w-]{11})/.exec(p)?.[1] || '';
    return ID.test(id) ? id : '';
  }

  /** The player of the video this page is about (not the previews of the home page). */
  function findPlayer() {
    const shorts = location.pathname.startsWith('/shorts/');
    const cands = shorts
      ? [...document.querySelectorAll('ytd-reel-video-renderer[is-active] .html5-video-player, #shorts-player')]
      : [document.getElementById('movie_player'), ...document.querySelectorAll('.html5-video-player')];
    let best = null;
    let area = 0;
    for (const p of cands) {
      if (!p || p.id === 'inline-preview-player' || p.closest('#inline-preview-player, ytd-video-preview')) continue;
      const r = p.getBoundingClientRect();
      const a = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
      if (a > area + 1) {
        best = p;
        area = a;
      }
    }
    return area >= 200 * 120 ? best : null;
  }

  const send = (msg) => {
    try {
      return chrome.runtime.sendMessage(msg).then((r) => {
        if (r?.error && !r.needHelper) throw new Error(r.error);
        return r;
      });
    } catch {
      teardown(); // extension reloaded: this script is orphaned
      return Promise.reject(new Error('PMT vừa được cập nhật. Tải lại trang.'));
    }
  };

  const bytes = (n) => {
    if (!(n > 0)) return '';
    if (n >= 1e9) return `~${(n / 1e9).toFixed(2)} GB`;
    return n >= 1e7 ? `~${Math.round(n / 1e6)} MB` : `~${(n / 1e6).toFixed(1)} MB`;
  };
  const clock = (s) => {
    s = Math.round(s || 0);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const ss = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
  };
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .wrap { position: absolute; left: 12px; top: 12px; z-index: 75; font: 500 14px/1.3 "YouTube Sans", Roboto, Arial, sans-serif; color: #fff; transition: opacity .2s; }
    .wrap.low { top: 64px; }
    .wrap.hide { opacity: 0; pointer-events: none; }
    .dl { position: relative; display: inline-flex; align-items: center; gap: 7px; height: 36px; padding: 0 14px 0 11px; border: 0; border-radius: 18px; cursor: pointer;
      background: rgba(15, 15, 15, .78); color: #fff; font: inherit; box-shadow: 0 1px 6px rgba(0,0,0,.35); overflow: hidden; backdrop-filter: blur(6px); }
    .dl:hover, .dl[aria-expanded="true"] { background: rgba(15, 118, 110, .95); }
    .dl:focus-visible { outline: 2px solid #5eead4; outline-offset: 2px; }
    .dl svg { color: #5eead4; flex: none; }
    .dl:hover svg, .dl[aria-expanded="true"] svg { color: #fff; }
    .dl.busy svg, .dl.ok svg { display: none; }
    .dl .bar { position: absolute; left: 0; bottom: 0; height: 3px; background: #2dd4bf; width: 0; transition: width .3s; }
    .dl.ok { background: rgba(21, 128, 61, .92); }
    .dl.err { background: rgba(185, 28, 28, .92); }
    .menu { position: absolute; left: 0; top: 44px; width: 320px; max-width: calc(100vw - 24px); overflow: auto; border-radius: 12px; padding: 8px 0;
      background: rgba(28, 28, 28, .96); box-shadow: 0 4px 24px rgba(0,0,0,.5); backdrop-filter: blur(8px); }
    .menu[hidden] { display: none; }
    .head { padding: 6px 16px 10px; border-bottom: 1px solid rgba(255,255,255,.12); margin-bottom: 4px; }
    .head .t { font-weight: 600; font-size: 14px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    .head .s { color: #aaa; font-size: 12px; font-weight: 400; margin-top: 3px; }
    .sec { padding: 6px 16px 2px; color: #aaa; font-size: 12px; font-weight: 500; text-transform: uppercase; letter-spacing: .04em; }
    .row { display: grid; grid-template-columns: 74px 1fr auto; align-items: center; gap: 8px; width: 100%; min-height: 34px; padding: 0 16px; border: 0;
      background: none; color: #fff; font: inherit; text-align: left; cursor: pointer; }
    .row:hover, .row:focus-visible { background: rgba(255,255,255,.1); outline: none; }
    .row .q { font-weight: 600; }
    .row .d { color: #bbb; font-size: 12px; font-weight: 400; }
    .row .z { color: #ddd; font-size: 12px; font-weight: 400; font-variant-numeric: tabular-nums; }
    .row.on .z { color: #5eead4; }
    .msg { padding: 10px 16px; color: #ddd; font-size: 13px; font-weight: 400; line-height: 1.45; }
    .msg.err { color: #fca5a5; }
    .msg.ok { color: #86efac; }
    .spin { display: inline-block; width: 14px; height: 14px; margin-right: 8px; vertical-align: -2px; border: 2px solid rgba(255,255,255,.25); border-top-color: #5eead4; border-radius: 50%; animation: r .8s linear infinite; }
    @keyframes r { to { transform: rotate(360deg); } }
    .btn { margin: 4px 16px 8px; height: 32px; padding: 0 14px; border: 0; border-radius: 16px; background: #0f766e; color: #fff; font: inherit; font-size: 13px; cursor: pointer; }
    .btn:hover { background: #115e59; }
    .link { border: 0; background: none; color: #5eead4; font: inherit; font-size: 13px; cursor: pointer; padding: 0; text-decoration: underline; }
    .foot { padding: 8px 16px 2px; color: #888; font-size: 11px; font-weight: 400; border-top: 1px solid rgba(255,255,255,.12); margin-top: 4px; }
  `;

  const S = { id: '', player: null, over: false, info: null, loading: null, error: '', needHelper: false, open: false, job: null, jobs: new Map(), hover: false, enabled: true };
  let host = null;
  let root = null;
  let els = {};
  let hideTimer = 0;
  let doneTimer = 0;

  function build() {
    host = document.createElement('pmt-yt-dl');
    root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>${CSS}</style>
      <div class="wrap hide">
        <button class="dl" type="button" aria-haspopup="menu" aria-expanded="false" title="Tải video hoặc âm thanh (PMT)">${ICON_DL}<span class="txt">Tải xuống</span><span class="bar"></span></button>
        <div class="menu" role="menu" hidden></div>
      </div>`;
    els = { wrap: root.querySelector('.wrap'), dl: root.querySelector('.dl'), txt: root.querySelector('.txt'), bar: root.querySelector('.bar'), menu: root.querySelector('.menu') };
    // The player toggles play / fullscreen on clicks and keys: they stay with PMT.
    for (const t of STOP) host.addEventListener(t, (e) => e.stopPropagation());
    host.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && S.open) close();
    });
    els.dl.addEventListener('click', () => (S.open ? close() : open()));
    els.dl.addEventListener('mouseenter', () => S.id && !S.info && !S.loading && !S.error && load());
    els.menu.addEventListener('click', onMenuClick);
  }

  // ------------------------------------------------------------ data
  function load(force = false) {
    const id = S.id;
    S.error = '';
    S.needHelper = false;
    const p = send({ type: 'yt:info', url: location.href, force })
      .then((r) => {
        if (S.id !== id) return;
        if (r?.needHelper) {
          S.needHelper = true;
          S.error = r.error;
        } else S.info = r;
      })
      .catch((e) => {
        if (S.id === id) S.error = e.message;
      })
      .finally(() => {
        if (S.loading === p) S.loading = null;
        render();
      });
    S.loading = p;
    render();
    return p;
  }

  async function start(key) {
    const c = S.info?.choices.find((x) => x.key === key);
    if (!c) return;
    close();
    S.job = { key, label: c.label, status: 'running', progress: 0, stage: 'Đang khởi động yt-dlp…' };
    renderButton();
    try {
      const r = await send({ type: 'yt:download', url: location.href, key });
      // Its first messages may have come before this answer.
      const known = S.jobs.get(r.jobId);
      if (known) S.job = known;
      else {
        S.job.id = r.jobId;
        S.jobs.set(r.jobId, S.job);
      }
    } catch (e) {
      S.job = { key, label: c.label, status: 'error', error: e.message };
    }
    renderButton();
  }

  function onJob(j) {
    if (!j || j.ytId !== S.id) return;
    const cur = S.jobs.get(j.id) || {};
    const next = { ...cur, ...j };
    S.jobs.set(j.id, next);
    if (!S.job || S.job.id === j.id || j.status === 'running' || (!S.job.id && S.job.key === j.key)) S.job = next;
    renderButton();
    if (S.open) render();
  }

  // ------------------------------------------------------------ view
  function renderButton() {
    if (!els.dl) return;
    const j = S.job;
    els.dl.classList.remove('busy', 'ok', 'err');
    clearTimeout(doneTimer);
    let text = 'Tải xuống';
    let width = 0;
    if (j?.status === 'running') {
      els.dl.classList.add('busy');
      const pct = Math.round((j.progress || 0) * 100);
      text = pct > 0 ? `${j.label} · ${pct}%` : `${j.label} · đang chuẩn bị…`;
      width = pct;
    } else if (j?.status === 'done') {
      els.dl.classList.add('ok');
      text = `Đã tải ${j.label} ✓`;
      doneTimer = setTimeout(() => {
        S.job = null;
        renderButton();
      }, 6000);
    } else if (j?.status === 'error') {
      els.dl.classList.add('err');
      text = 'Lỗi tải – bấm để xem';
    }
    els.txt.textContent = text;
    els.bar.style.width = `${width}%`;
    els.dl.title = j?.status === 'error' ? j.error || '' : j?.stage || 'Tải video hoặc âm thanh (PMT)';
    visibility();
  }

  function render() {
    renderButton();
    if (!S.open) return;
    const v = S.info;
    const parts = [];
    if (v) {
      const sub = [v.channel, v.duration ? clock(v.duration) : '', v.isLive ? 'đang phát trực tiếp' : ''].filter(Boolean).join(' · ');
      parts.push(`<div class="head"><div class="t">${esc(v.title)}</div>${sub ? `<div class="s">${esc(sub)}</div>` : ''}</div>`);
    }
    const j = S.job;
    if (j?.status === 'error') parts.push(`<div class="msg err">Tải ${esc(j.label)} lỗi: ${esc(j.error)}</div>`);
    else if (j?.status === 'done') parts.push(`<div class="msg ok">Đã tải xong ${esc(j.label)}. <button class="link" data-act="open" type="button">Mở thư mục</button></div>`);
    else if (j?.status === 'running') parts.push(`<div class="msg">${esc(j.label)}: ${Math.round((j.progress || 0) * 100)}%${j.stage ? ` · ${esc(j.stage)}` : ''}${j.speed ? ` · ${esc(j.speed)}` : ''}</div>`);
    if (S.loading && !v) parts.push('<div class="msg"><span class="spin"></span>Đang lấy danh sách chất lượng… (vài giây)</div>');
    else if (S.needHelper) parts.push(`<div class="msg err">${esc(S.error)}</div><button class="btn" data-act="options" type="button">Mở Cài đặt PMT</button>`);
    else if (S.error && !v) parts.push(`<div class="msg err">${esc(S.error)}</div><button class="btn" data-act="retry" type="button">Thử lại</button>`);
    else if (v) {
      const running = new Set([...S.jobs.values()].filter((x) => x.status === 'running').map((x) => x.key));
      const row = (c) =>
        `<button class="row${running.has(c.key) ? ' on' : ''}" role="menuitem" type="button" data-key="${esc(c.key)}"><span class="q">${esc(c.label)}</span><span class="d">${esc(c.detail)}</span><span class="z">${running.has(c.key) ? 'đang tải…' : bytes(c.size)}</span></button>`;
      const vids = v.choices.filter((c) => c.kind === 'video');
      const auds = v.choices.filter((c) => c.kind === 'audio');
      if (vids.length) parts.push('<div class="sec">Video</div>', ...vids.map(row));
      if (auds.length) parts.push('<div class="sec">Chỉ âm thanh</div>', ...auds.map(row));
      if (!vids.length && !auds.length) parts.push('<div class="msg">yt-dlp không thấy định dạng nào tải được cho video này.</div>');
      parts.push('<div class="foot">PMT · tải bằng yt-dlp, lưu vào thư mục lưu của PMT</div>');
    }
    els.menu.innerHTML = parts.join('');
    fitMenu();
  }

  function fitMenu() {
    if (!S.player || els.menu.hidden) return;
    const pr = S.player.getBoundingClientRect();
    const top = els.wrap.getBoundingClientRect().top - pr.top + 44;
    els.menu.style.maxHeight = `${Math.max(160, pr.height - top - 12)}px`;
  }

  function onMenuClick(e) {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.key) start(b.dataset.key);
    else if (b.dataset.act === 'retry') load(true);
    else if (b.dataset.act === 'options') send({ type: 'open:options' }).catch(() => {});
    else if (b.dataset.act === 'open' && S.job?.id) send({ type: 'job:open', jobId: S.job.id }).catch(() => {});
  }

  function open() {
    S.open = true;
    els.menu.hidden = false;
    els.dl.setAttribute('aria-expanded', 'true');
    if (!S.info && !S.loading) load();
    render();
    els.menu.querySelector('.row, .btn')?.focus({ preventScroll: true });
  }

  function close() {
    S.open = false;
    els.menu.hidden = true;
    els.dl.setAttribute('aria-expanded', 'false');
    if (S.job?.status === 'error') S.job = null;
    renderButton();
  }

  /** Embedded players and full screen show the title at the top left; Shorts their play / volume buttons. */
  const low = (p) => S.over || window !== top || p.classList.contains('ytp-embed') || document.fullscreenElement === p || p.classList.contains('ytp-fullscreen') || location.pathname.startsWith('/shorts/');

  /** Shown with the player's own controls, and always while the menu or a download is on. */
  function visibility() {
    if (!els.wrap || !S.player) return;
    const p = S.player;
    const controls = !p.classList.contains('ytp-autohide') && (S.hover || p.classList.contains('paused-mode') || p.classList.contains('ended-mode'));
    const show = S.enabled && (S.open || controls || S.hover || S.job?.status === 'running' || S.job?.status === 'done');
    els.wrap.classList.toggle('hide', !show);
    els.wrap.classList.toggle('low', low(p));
    place();
  }

  /** Over the player when it is mounted outside it (see attach). */
  function place() {
    const w = els.wrap;
    if (!w || !S.player) return;
    if (!S.over) {
      w.style.cssText = '';
      return;
    }
    const r = S.player.getBoundingClientRect();
    w.style.cssText = `position: fixed; z-index: 2147483000; left: ${Math.round(r.left + 12)}px; top: ${Math.round(r.top + (low(S.player) ? 64 : 12))}px;`;
  }

  /**
   * Whether YouTube draws another layer over the middle of the player (the 2026 embed UI
   * keeps its controls outside the player): the button inside it would be under that layer
   * and the player would get no mouse events.
   */
  function covered(p) {
    const r = p.getBoundingClientRect();
    const e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!e && e !== host && !p.contains(e);
  }

  // ------------------------------------------------------------ mounting
  const onEnter = () => {
    S.hover = true;
    clearTimeout(hideTimer);
    visibility();
  };
  const onMove = () => {
    S.hover = true;
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      S.hover = false;
      visibility();
    }, 2500);
    visibility();
  };
  const onLeave = () => {
    S.hover = false;
    visibility();
  };
  // Mounted outside the player: the mouse is followed over the player's box.
  const onDocMove = (e) => {
    if (!S.over || !S.player) return;
    const r = S.player.getBoundingClientRect();
    if (e.clientX >= r.left && e.clientX < r.right && e.clientY >= r.top && e.clientY < r.bottom) onMove();
    else if (S.hover) onLeave();
  };
  const onDocLeave = () => S.over && onLeave();
  const classWatch = new MutationObserver(() => visibility());

  /**
   * Puts the button in the player, so it follows the player everywhere (full screen too).
   * When another layer covers the player, it goes on top of the page instead, placed over
   * the player's box (kept until the menu closes, so it never moves under the mouse).
   */
  function attach(player) {
    // Only embeds: on watch pages the sticky header can cover the player while scrolling.
    const over = S.open && S.player === player ? S.over : location.pathname.startsWith('/embed/') && covered(player);
    const parent = over ? document.fullscreenElement || document.body || document.documentElement : player;
    if (S.player === player && S.over === over && host?.parentNode === parent) return place();
    detachPlayer();
    S.player = player;
    S.over = over;
    if (!host) build();
    parent.append(host);
    if (!over) {
      player.addEventListener('mouseenter', onEnter);
      player.addEventListener('mousemove', onMove);
      player.addEventListener('mouseleave', onLeave);
    }
    classWatch.observe(player, { attributes: true, attributeFilter: ['class'] });
    visibility();
  }

  function detachPlayer() {
    const p = S.player;
    if (!p) return;
    p.removeEventListener('mouseenter', onEnter);
    p.removeEventListener('mousemove', onMove);
    p.removeEventListener('mouseleave', onLeave);
    classWatch.disconnect();
    S.player = null;
  }

  /** Follows YouTube's page changes (it never reloads): the video, its player. */
  function sync() {
    const id = S.enabled ? videoId() : '';
    if (id !== S.id) {
      S.id = id;
      S.info = null;
      S.loading = null;
      S.error = '';
      S.needHelper = false;
      S.job = null;
      S.jobs.clear();
      if (els.menu) close();
    }
    const player = id ? findPlayer() : null;
    if (!player) {
      detachPlayer();
      host?.remove();
      return;
    }
    attach(player);
  }

  function teardown() {
    clearInterval(timer);
    detachPlayer();
    host?.remove();
    window.removeEventListener('yt-navigate-finish', sync);
    document.removeEventListener('fullscreenchange', onFullscreen);
    document.removeEventListener('mousemove', onDocMove, true);
    document.documentElement.removeEventListener('mouseleave', onDocLeave);
    window.removeEventListener('resize', place);
    window.removeEventListener('scroll', place, true);
  }

  document.addEventListener(
    'pointerdown',
    (e) => {
      if (S.open && host && !e.composedPath().includes(host)) close();
    },
    true,
  );
  const onFullscreen = () => {
    sync(); // on top of the page: move into the full-screen element
    visibility();
  };
  document.addEventListener('fullscreenchange', onFullscreen);
  document.addEventListener('mousemove', onDocMove, { capture: true, passive: true });
  document.documentElement.addEventListener('mouseleave', onDocLeave);
  window.addEventListener('resize', place);
  window.addEventListener('scroll', place, { capture: true, passive: true });
  window.addEventListener('yt-navigate-finish', sync);
  const timer = setInterval(sync, 1000);
  try {
    chrome.runtime.onMessage.addListener((m) => {
      if (m?.type === 'yt:job') onJob(m.job);
    });
    chrome.storage.local.get('settings').then((r) => {
      S.enabled = r.settings?.ytButton !== false;
      sync();
    });
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area !== 'local' || !ch.settings) return;
      S.enabled = ch.settings.newValue?.ytButton !== false;
      sync();
    });
  } catch {}
  sync();
})();
