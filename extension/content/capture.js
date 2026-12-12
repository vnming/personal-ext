// Full-page screenshot helper (isolated world). The service worker scrolls the page
// through window.__pmtCap and captures each viewport, then stitches the tiles.
(() => {
  if (window.__pmtCap) return;
  let saved = null;
  const raf2 = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  window.__pmtCap = {
    prepare() {
      const de = document.documentElement;
      const body = document.body;
      const style = document.createElement('style');
      style.textContent =
        'html{scroll-behavior:auto!important;scrollbar-width:none!important}' +
        'html::-webkit-scrollbar,body::-webkit-scrollbar{display:none!important;width:0!important;height:0!important}';
      de.appendChild(style);
      const fixed = [];
      for (const el of document.querySelectorAll('body *')) {
        const pos = getComputedStyle(el).position;
        if (pos === 'fixed' || pos === 'sticky') {
          fixed.push([el, el.style.getPropertyValue('visibility'), el.style.getPropertyPriority('visibility')]);
        }
      }
      saved = { x: window.scrollX, y: window.scrollY, style, fixed, hidden: false };
      return {
        totalH: Math.max(de.scrollHeight, body ? body.scrollHeight : 0, de.clientHeight),
        totalW: de.scrollWidth,
        vw: window.innerWidth,
        vh: window.innerHeight,
        dpr: window.devicePixelRatio || 1,
      };
    },

    async scrollTo(y, first) {
      if (!saved) throw new Error('not prepared');
      // Keep fixed headers in the first tile only, so they are not repeated.
      if (!first && !saved.hidden) {
        for (const [el] of saved.fixed) el.style.setProperty('visibility', 'hidden', 'important');
        saved.hidden = true;
      }
      window.scrollTo(0, y);
      await raf2();
      await sleep(150);
      return window.scrollY;
    },

    restore() {
      if (!saved) return;
      for (const [el, v, p] of saved.fixed) {
        if (v) el.style.setProperty('visibility', v, p);
        else el.style.removeProperty('visibility');
      }
      saved.style.remove();
      window.scrollTo(saved.x, saved.y);
      saved = null;
    },
  };
})();
