// YouTube video pages: which video a URL shows, and the download choices (video qualities,
// MP3 / M4A audio) built from yt-dlp's format list, with the size each one will have.
// Pure functions, shared by the service worker, the popup and the unit tests (the button
// on YouTube pages gets the choices ready-made from the service worker).

const ID = /^[\w-]{11}$/;
const YT_HOST = /(^|\.)(youtube\.com|youtube-nocookie\.com)$/i;

/** The 11-character id of the video a YouTube URL shows ('' for other pages). */
export function ytVideoId(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return '';
  }
  const host = u.hostname.toLowerCase();
  let id = '';
  if (host === 'youtu.be') id = u.pathname.split('/')[1] || '';
  else if (YT_HOST.test(host)) {
    if (u.pathname === '/watch') id = u.searchParams.get('v') || '';
    else id = /^\/(?:shorts|live|embed|v|e)\/([\w-]{11})(?:[/?#]|$)/.exec(u.pathname)?.[1] || '';
  }
  return ID.test(id) ? id : '';
}

export const ytWatchUrl = (id) => `https://www.youtube.com/watch?v=${id}`;
export const ytThumb = (id) => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;

/** yt-dlp --audio-quality 0 makes VBR MP3 of about this bitrate (kbit/s): used for the size. */
export const MP3_KBPS = 245;

const CODECS = [
  [/^avc1|^h264/i, 'H.264'],
  [/^vp0?9/i, 'VP9'],
  [/^av01/i, 'AV1'],
  [/^hev1|^hvc1|^h265/i, 'H.265'],
];
const codecName = (c) => CODECS.find(([re]) => re.test(c || ''))?.[1] || String(c || '').split('.')[0];

/**
 * Download choices for one video, best first: one per video height, then MP3 and M4A.
 * Each choice says what the helper will be asked for ({kind:'video', height} or
 * {kind:'audio', format}) and how it will look (label, detail, approximate size in bytes).
 * The size follows the format yt-dlp is going to pick: H.264 + M4A when preferH264 (as the
 * helper's "-S res:H,vcodec:h264,acodec:m4a"), else AV1 > VP9 > H.264 + Opus.
 */
export function ytChoices(info, { preferH264 = true } = {}) {
  const formats = (info?.formats || []).filter((f) => f && f.protocol !== 'mhtml');
  const size = (f) => (f && f.filesize > 0 ? f.filesize : 0);
  const abr = (f) => f.abr || f.tbr || 0;
  const audio = formats.filter((f) => (f.vcodec === 'none' || !f.vcodec) && f.acodec && f.acodec !== 'none');
  const plain = audio.filter((f) => !/drc/i.test(f.id || '') && !/drc/i.test(f.note || ''));
  const bestOf = (re) => (plain.length ? plain : audio).filter((f) => re.test(f.acodec)).sort((a, b) => abr(b) - abr(a))[0];
  const m4a = bestOf(/^mp4a/i);
  const opus = bestOf(/opus/i);
  const anyAudio = (plain.length ? plain : audio).slice().sort((a, b) => abr(b) - abr(a))[0];
  const pairAudio = (preferH264 ? m4a || opus : opus || m4a) || anyAudio;

  const order = preferH264 ? ['H.264', 'VP9', 'AV1', 'H.265'] : ['AV1', 'VP9', 'H.264', 'H.265'];
  const rank = (f) => {
    const i = order.indexOf(codecName(f.vcodec));
    return i < 0 ? 9 : i;
  };
  const video = formats.filter((f) => f.height > 0 && f.vcodec && f.vcodec !== 'none');
  const out = [];
  for (const height of [...new Set(video.map((f) => f.height))].sort((a, b) => b - a)) {
    const best = video
      .filter((f) => f.height === height)
      .sort((a, b) => rank(a) - rank(b) || (b.fps || 0) - (a.fps || 0) || (a.protocol === 'https' ? 0 : 1) - (b.protocol === 'https' ? 0 : 1) || size(b) - size(a))[0];
    const muxed = best.acodec && best.acodec !== 'none';
    const short = best.width > 0 ? Math.min(best.width, height) : height; // portrait videos (Shorts): 1080p, not 1920p
    const total = size(best) && (muxed ? size(best) : size(pairAudio) ? size(best) + size(pairAudio) : 0);
    out.push({
      key: `v${height}`,
      kind: 'video',
      height,
      label: `${short}p${best.fps > 30 ? Math.round(best.fps) : ''}`,
      detail: `MP4 · ${codecName(best.vcodec)}${/hdr/i.test(best.dynamicRange || '') ? ' · HDR' : ''}`,
      size: total || 0,
    });
  }
  if (audio.length) {
    const seconds = info?.duration > 0 ? info.duration : 0;
    out.push({ key: 'mp3', kind: 'audio', format: 'mp3', label: 'MP3', detail: `Âm thanh · ~${MP3_KBPS} kbps`, size: seconds ? Math.round((seconds * MP3_KBPS * 1000) / 8) : 0 });
    const src = m4a || anyAudio;
    out.push({ key: 'm4a', kind: 'audio', format: 'm4a', label: 'M4A', detail: `Âm thanh gốc · ${Math.round(abr(src)) || '?'} kbps`, size: size(src) });
  }
  return out;
}

/** yt-dlp errors that cookies of a signed-in YouTube session can solve. */
export const NEEDS_LOGIN = /sign in|log in|login|confirm your age|age[- ]?restrict|inappropriate|members[- ]only|join this channel|private video|use --cookies/i;

/** yt-dlp's YouTube errors in plain words. */
export function ytError(msg) {
  const m = String(msg || '').replace(/^ERROR:\s*(\[[^\]]+\]\s*)?([\w-]{11}:\s*)?/i, '');
  if (/not a bot/i.test(m)) return 'YouTube yêu cầu xác minh "không phải bot". Mở youtube.com trong trình duyệt (đăng nhập nếu được) rồi thử lại.';
  if (/confirm your age|age[- ]?restrict|inappropriate/i.test(m)) return 'Video giới hạn độ tuổi: cần đăng nhập YouTube trong trình duyệt rồi thử lại.';
  if (/private video/i.test(m)) return 'Video riêng tư: chỉ tải được khi tài khoản YouTube đang đăng nhập có quyền xem.';
  if (/members[- ]only|join this channel/i.test(m)) return 'Video chỉ dành cho hội viên kênh: cần đăng nhập tài khoản là hội viên.';
  if (/drm|protected/i.test(m)) return 'Video có DRM (phim, nhạc trả phí): không tải được.';
  if (/premieres? in|live event will begin|this live event/i.test(m)) return 'Video chưa công chiếu hoặc buổi phát trực tiếp chưa bắt đầu.';
  if (/requested format is not available/i.test(m)) return 'Không còn chất lượng này. Mở lại danh sách để lấy chất lượng mới.';
  if (/video unavailable|not available|removed|terminated|does not exist/i.test(m)) return 'Video không xem được (đã bị xoá, bị chặn ở quốc gia này hoặc không tồn tại).';
  if (/http error 403|forbidden/i.test(m)) return 'YouTube từ chối tải (HTTP 403). Thử lại sau ít phút; nếu vẫn lỗi, cập nhật yt-dlp (chạy lại helper\\install.cmd).';
  return m.trim() || 'yt-dlp báo lỗi không rõ.';
}
