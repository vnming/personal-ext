// YouTube videos: the qualities yt-dlp offers for a video (cached, asked once at a time)
// and downloads of one of them, for the popup's YouTube card and the button PMT adds to
// YouTube's player (content/youtube.js).
import * as native from './native.js';
import { downloadViaHelper } from './jobs.js';
import { cookiesTxt } from './net.js';
import { getSettings } from '../lib/settings.js';
import { NEEDS_LOGIN, ytChoices, ytError, ytThumb, ytVideoId, ytWatchUrl } from '../lib/youtube.js';

const TTL = 20 * 60e3; // stream URLs and sizes stay valid long enough
const cache = new Map(); // video id -> { at, value } | { at, promise }

/** Why YouTube cannot be downloaded right now, or '' when the helper is ready. */
async function helperProblem() {
  const st = await native.ping();
  if (!st.ok) return 'Cần cài helper của PMT (yt-dlp) để tải video YouTube. Chạy helper\\install.cmd, xem trang Cài đặt.';
  if (!st.ytdlp) return 'Helper chưa có yt-dlp: chạy lại helper\\install.cmd.';
  return '';
}

/**
 * Title, channel, length and download choices of the video `url` shows.
 * First asked without cookies (yt-dlp gets every format that way); a video that needs a
 * signed-in session (age limit, members, private) is asked again with this browser's
 * YouTube cookies, and its downloads send them too.
 */
export async function info(url, { force = false } = {}) {
  const id = ytVideoId(url);
  if (!id) throw new Error('Đây không phải trang video YouTube.');
  const hit = cache.get(id);
  if (hit && !force && (hit.promise || Date.now() - hit.at < TTL)) return hit.promise || hit.value;
  const promise = (async () => {
    const problem = await helperProblem();
    if (problem) {
      cache.delete(id); // asked again once the helper is installed
      return { id, needHelper: true, error: problem };
    }
    const s = await getSettings();
    const ask = (cookies) => native.request('info', { url: ytWatchUrl(id), cookies }, 120000);
    let raw;
    let needCookies = false;
    try {
      raw = await ask('');
    } catch (e) {
      const cookies = s.sendCookies && NEEDS_LOGIN.test(e.message) ? await cookiesTxt(['https://www.youtube.com/']) : '';
      if (!cookies) throw new Error(ytError(e.message));
      try {
        raw = await ask(cookies);
        needCookies = true;
      } catch (e2) {
        throw new Error(ytError(e2.message));
      }
    }
    const value = {
      id,
      url: ytWatchUrl(id),
      title: raw.title || '',
      channel: raw.channel || '',
      duration: raw.duration || 0,
      isLive: !!raw.isLive,
      thumb: ytThumb(id),
      choices: ytChoices(raw, { preferH264: s.preferH264 }),
      needCookies,
    };
    cache.set(id, { at: Date.now(), value });
    return value;
  })();
  cache.set(id, { at: Date.now(), promise });
  promise.catch(() => cache.delete(id));
  return promise;
}

/** Downloads one choice of info(url).choices; progress goes to tabId when given. */
export async function download({ url, key, tabId }) {
  const v = await info(url);
  if (v.needHelper) throw new Error(v.error);
  const c = v.choices.find((x) => x.key === key);
  if (!c) throw new Error('Không còn chất lượng này. Mở lại danh sách.');
  const jobId = await downloadViaHelper({
    url: v.url,
    pageUrl: v.url,
    title: `${v.title || 'YouTube'} · ${c.label}`,
    kind: c.kind === 'audio' ? 'audio' : 'page',
    maxHeight: c.height,
    audioFormat: c.format || '',
    cookies: v.needCookies ? 'yes' : 'no',
    ytId: v.id,
    tabId,
    choiceKey: c.key,
    label: c.label,
  });
  return { jobId };
}
