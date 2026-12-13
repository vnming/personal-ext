// User settings, stored in chrome.storage.local under "settings".

export const DEFAULTS = Object.freeze({
  // Where files go, always straight into the folder (no subfolders):
  // 'folder' = PMT's own folder, saveDir or else the user's Downloads folder, independent of
  //   the browser's download setting (the helper moves each finished download there);
  // 'downloads' = the browser's Downloads folder; 'ask' = "Save as" dialog for each file.
  saveMode: 'folder',
  saveDir: '', // absolute folder; '' = the user's Downloads folder (from the helper)
  saveVersion: 2, // 2: no subfolders, 'folder' is the default
  maxHeight: 1080, // highest video quality to pick by default
  minImageSize: 120, // px, both width and height
  preferOriginalImages: true, // try URL heuristics for full-size images
  preferHelper: true, // send HLS/DASH to the helper (yt-dlp) when it is installed
  sendCookies: true, // pass this site's cookies to yt-dlp for logged-in content
  ytButton: true, // "Tải xuống" button on YouTube's player
  preferH264: true, // prefer H.264/AAC when two formats have the same height
  helperOutDir: '', // legacy: helper output folder (now follows the save location)
  autoMergeMse: true, // merge separately saved blob-video tracks (WebM / fallback) with ffmpeg
  deleteMseSources: true, // delete the separate track files after a successful merge
  screenshotMethod: 'stitch', // 'stitch' (scroll + join) | 'cdp' (DevTools protocol)
});

export async function getSettings() {
  const r = await chrome.storage.local.get('settings');
  return migrate({ ...DEFAULTS, ...(r.settings || {}) }, r.settings);
}

/**
 * Settings saved before version 2 hold every default of that time, so 'downloads' there is
 * the old default (<Downloads>/PMT/<site>), not a choice: it becomes the new default.
 */
export function migrate(s, stored) {
  if (!stored || stored.saveVersion >= 2) return s;
  const { subdir, ...rest } = s;
  return { ...rest, saveMode: s.saveMode === 'downloads' ? 'folder' : s.saveMode, saveVersion: 2 };
}

export async function setSettings(patch) {
  const next = { ...(await getSettings()), ...patch };
  await chrome.storage.local.set({ settings: next });
  return next;
}
