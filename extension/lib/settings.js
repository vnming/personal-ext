// User settings, stored in chrome.storage.local under "settings".

export const DEFAULTS = Object.freeze({
  // Where files go: 'downloads' = <browser Downloads>/<subdir>; 'ask' = "Save as" dialog
  // for each file; 'folder' = moved into saveDir by the helper after downloading.
  saveMode: 'downloads',
  saveDir: '', // absolute folder for saveMode 'folder'
  subdir: 'PMT', // folder inside the browser's Downloads folder
  maxHeight: 1080, // highest video quality to pick by default
  minImageSize: 120, // px, both width and height
  preferOriginalImages: true, // try URL heuristics for full-size images
  preferHelper: true, // send HLS/DASH to the helper (yt-dlp) when it is installed
  sendCookies: true, // pass this site's cookies to yt-dlp for logged-in content
  preferH264: true, // prefer H.264/AAC when two formats have the same height
  helperOutDir: '', // legacy: helper output folder (now follows the save location)
  autoMergeMse: true, // merge separately saved blob-video tracks (WebM / fallback) with ffmpeg
  deleteMseSources: true, // delete the separate track files after a successful merge
  screenshotMethod: 'stitch', // 'stitch' (scroll + join) | 'cdp' (DevTools protocol)
});

export async function getSettings() {
  const r = await chrome.storage.local.get('settings');
  return { ...DEFAULTS, ...(r.settings || {}) };
}

export async function setSettings(patch) {
  const next = { ...(await getSettings()), ...patch };
  await chrome.storage.local.set({ settings: next });
  return next;
}
