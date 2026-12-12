// Per-tab registry of detected media. Kept in memory and mirrored to
// chrome.storage.session so it survives service-worker restarts.
import { hashId } from '../lib/util.js';

const MAX_ITEMS = 400;
const cache = new Map(); // tabId -> TabState
const dirty = new Set();
let flushTimer = null;

/**
 * @typedef {{items: Map<string, any>, children: Set<string>, mse: Map<string, any>, drm: string|null, yt: boolean, pick: object|null, ready?: Promise<void>}} TabState
 */

const key = (tabId) => `tab:${tabId}`;

export function itemId(url) {
  return hashId(url);
}

/** @returns {Promise<TabState>} */
export async function getTab(tabId) {
  let t = cache.get(tabId);
  if (!t) {
    t = { items: new Map(), children: new Set(), mse: new Map(), drm: null, yt: false, pick: null };
    cache.set(tabId, t);
    t.ready = chrome.storage.session.get(key(tabId)).then((r) => {
      const d = r[key(tabId)];
      if (!d) return;
      for (const it of d.items || []) if (!t.items.has(it.id)) t.items.set(it.id, it);
      for (const c of d.children || []) t.children.add(c);
      for (const s of d.mse || []) if (!t.mse.has(s.key)) t.mse.set(s.key, s);
      t.drm = t.drm || d.drm || null;
      t.yt = t.yt || !!d.yt;
      t.pick = t.pick || d.pick || null;
    });
  }
  await t.ready;
  return t;
}

export function persist(tabId) {
  dirty.add(tabId);
  if (flushTimer) return;
  flushTimer = setTimeout(flush, 300);
}

async function flush() {
  flushTimer = null;
  const out = {};
  for (const id of dirty) {
    const t = cache.get(id);
    if (!t) continue;
    let items = [...t.items.values()];
    if (items.length > MAX_ITEMS) {
      items = items.slice(-MAX_ITEMS);
      t.items = new Map(items.map((i) => [i.id, i]));
    }
    out[key(id)] = {
      items,
      children: [...t.children].slice(-800),
      mse: [...t.mse.values()],
      drm: t.drm,
      yt: t.yt,
      pick: t.pick || null, // media picked on the page ("Chỉ định" tab)
    };
  }
  dirty.clear();
  try {
    await chrome.storage.session.set(out);
  } catch (e) {
    console.warn('[PMT] session storage write failed', e);
  }
}

export async function clearTab(tabId) {
  cache.delete(tabId);
  dirty.delete(tabId);
  await chrome.storage.session.remove(key(tabId)).catch(() => {});
}

export function visibleCount(t) {
  let n = 0;
  for (const it of t.items.values()) if (!it.hidden && it.kind !== 'image') n++;
  for (const s of t.mse.values()) if (s.tracks?.length) n++;
  return n;
}
