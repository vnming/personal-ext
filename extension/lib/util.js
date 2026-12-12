// Shared helpers. Pure functions only (usable in service worker, pages and Node tests).

export function uid(n = 10) {
  const a = crypto.getRandomValues(new Uint8Array(n));
  return Array.from(a, (b) => (b % 36).toString(36)).join('');
}

export function formatBytes(n) {
  if (n == null || !Number.isFinite(n) || n <= 0) return '';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n < 10 && i > 0 ? n.toFixed(1) : Math.round(n)} ${u[i]}`;
}

export function formatDuration(sec) {
  if (!sec || !Number.isFinite(sec)) return '';
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const p = (v) => String(v).padStart(2, '0');
  return h ? `${h}:${p(m)}:${p(s)}` : `${m}:${p(s)}`;
}

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** Makes a string safe as one Windows/Chrome file name segment (no folders). */
export function sanitizeFilename(name, max = 120) {
  let s = String(name ?? '')
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*~%]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (!s) s = 'file';
  if (RESERVED.test(s.split('.')[0])) s = '_' + s;
  const chars = Array.from(s);
  if (chars.length > max) s = chars.slice(0, max).join('').trim().replace(/[.\s]+$/g, '');
  return s || 'file';
}

/** Folder segment: sanitized, never empty, no dots at the edges. */
export function sanitizeFolder(name) {
  return sanitizeFilename(name, 60).replace(/\.+$/, '') || 'files';
}

export function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

export function folderForHost(url) {
  return sanitizeFolder(hostOf(url).replace(/^www\./, '') || 'other');
}

export function extFromUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'data:') {
      const m = url.match(/^data:([^;,]+)/i);
      return m ? extFromMime(m[1]) : '';
    }
    const m = u.pathname.match(/\.([a-z0-9]{2,5})$/i);
    return m ? m[1].toLowerCase() : '';
  } catch {
    return '';
  }
}

const MIME_EXT = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'video/x-matroska': 'mkv',
  'video/x-flv': 'flv',
  'video/ogg': 'ogv',
  'video/mp2t': 'ts',
  'video/3gpp': '3gp',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/webm': 'weba',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/flac': 'flac',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
  'image/x-icon': 'ico',
  'image/vnd.microsoft.icon': 'ico',
  'image/heic': 'heic',
  'image/tiff': 'tif',
};

export function extFromMime(m) {
  return MIME_EXT[String(m || '').split(';')[0].trim().toLowerCase()] || '';
}

export function baseNameFromUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'data:' || u.protocol === 'blob:') return '';
    const seg = u.pathname.split('/').filter(Boolean).pop() || '';
    let dec = seg;
    try {
      dec = decodeURIComponent(seg);
    } catch {}
    return dec.replace(/\.[a-z0-9]{2,5}$/i, '');
  } catch {
    return '';
  }
}

const RANGE_PARAMS = ['bytestart', 'byteend', 'range', 'rn', 'rbuf'];

/** Removes byte-range query params so one media file is not listed many times. */
export function stripRangeParams(url) {
  try {
    const u = new URL(url);
    let changed = false;
    for (const p of RANGE_PARAMS) {
      if (u.searchParams.has(p)) {
        u.searchParams.delete(p);
        changed = true;
      }
    }
    return changed ? u.href : url;
  } catch {
    return url;
  }
}

/** Short stable hash used as item id. */
export function hashId(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36) + str.length.toString(36);
}

/** Trailing-edge throttle: runs at most once per `ms`, always runs the last call. */
export function throttle(fn, ms) {
  let timer = null;
  let last = 0;
  let pendingArgs = null;
  return (...args) => {
    pendingArgs = args;
    const now = Date.now();
    const wait = Math.max(0, ms - (now - last));
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      last = Date.now();
      const a = pendingArgs;
      pendingArgs = null;
      fn(...a);
    }, wait);
  };
}

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** Runs `worker(item, index)` over items with at most `limit` in flight. */
export async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await worker(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

export function originOf(url) {
  try {
    const o = new URL(url).origin;
    return o === 'null' ? '' : o;
  } catch {
    return '';
  }
}

/**
 * The browser's Downloads folder, worked out from a finished download: its absolute
 * path and the relative path PMT asked for ("PMT/site/name.mp4"). '' if they do not match.
 */
export function downloadsRootFrom(absPath, relPath) {
  const abs = String(absPath || '');
  const rel = String(relPath || '');
  if (!abs || !rel) return '';
  const sep = abs.includes('\\') ? '\\' : '/';
  const absDir = abs.slice(0, abs.lastIndexOf(sep));
  const relDir = rel.split('/').slice(0, -1).join(sep);
  if (!relDir) return absDir;
  if (absDir.toLowerCase().endsWith(`${sep}${relDir}`.toLowerCase())) return absDir.slice(0, absDir.length - relDir.length - 1);
  return '';
}

/** Joins folder names with the separator the base path already uses. */
export function joinPath(base, ...parts) {
  const sep = String(base).includes('\\') ? '\\' : '/';
  return [String(base).replace(/[\\/]+$/, ''), ...parts.filter(Boolean)].join(sep);
}
