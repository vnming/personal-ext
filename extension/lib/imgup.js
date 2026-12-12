// Heuristics that turn a resized-image URL into its likely original. Each rule is
// conservative; the popup verifies the candidate loads and is larger before using it.

export function upgradeImageUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol)) return null;
  const h = u.hostname;
  const p = u.pathname;

  // Twitter/X: ?format=jpg&name=small -> name=orig ; legacy :small suffix
  if (h === 'pbs.twimg.com') {
    if (u.searchParams.has('name') && u.searchParams.get('name') !== 'orig') {
      u.searchParams.set('name', 'orig');
      return u.href;
    }
    const m = p.match(/^(.*\.(?:jpe?g|png|webp)):(small|medium|large|thumb|\d+x\d+)$/i);
    if (m) return `${u.origin}${m[1]}:orig`;
    return null;
  }

  // Google user content / Blogger / YouTube channel art: =s320-c, =w400-h300 -> =s0
  if (/(^|\.)(googleusercontent\.com|ggpht\.com|bp\.blogspot\.com)$/.test(h)) {
    if (/=[swh]\d+[^/=]*$/.test(p) && !/=s0$/.test(p)) return `${u.origin}${p.replace(/=[^/=]*$/, '=s0')}${u.search}`;
    const seg = p.match(/\/(s|w)\d+(-[^/]*)?\//);
    if (seg) return `${u.origin}${p.replace(/\/(s|w)\d+(-[^/]*)?\//, '/s0/')}${u.search}`;
    return null;
  }

  // Pinterest: /236x/ab/cd/x.jpg -> /originals/ab/cd/x.jpg
  if (h === 'i.pinimg.com' && /^\/\d+x\d*\//.test(p)) {
    return `${u.origin}${p.replace(/^\/\d+x\d*\//, '/originals/')}`;
  }

  // WordPress Photon (i0.wp.com): drop resize params
  if (/^i\d\.wp\.com$/.test(h) && ['resize', 'w', 'h', 'fit'].some((k) => u.searchParams.has(k))) {
    for (const k of ['resize', 'w', 'h', 'fit', 'quality']) u.searchParams.delete(k);
    return u.href;
  }

  // Shopify: name_300x.jpg, name_300x200.jpg, name_x300@2x.jpg
  if (/shopify/.test(h)) {
    const np = p.replace(/_(\d+x\d*|x\d+)(?:_crop_\w+)?(@\dx)?(?=\.(jpe?g|png|webp|gif)$)/i, '');
    if (np !== p) return `${u.origin}${np}${u.search}`;
  }

  // WordPress uploads: name-300x200.jpg -> name.jpg
  if (/-\d{2,4}x\d{2,4}\.(jpe?g|png|webp|gif)$/i.test(p)) {
    return `${u.origin}${p.replace(/-\d{2,4}x\d{2,4}(?=\.(jpe?g|png|webp|gif)$)/i, '')}${u.search}`;
  }
  return null;
}
