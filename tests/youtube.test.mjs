// YouTube: video ids from URLs, the quality list (order, labels, sizes) built from yt-dlp's
// format list, and yt-dlp errors in plain words.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ytVideoId, ytChoices, ytError, NEEDS_LOGIN, MP3_KBPS } from '../extension/lib/youtube.js';

test('ytVideoId: watch, youtu.be, shorts, live, embed; other pages give ""', () => {
  const id = 'dQw4w9WgXcQ';
  for (const u of [
    `https://www.youtube.com/watch?v=${id}`,
    `https://www.youtube.com/watch?app=desktop&v=${id}&t=42s`,
    `https://m.youtube.com/watch?v=${id}`,
    `https://youtu.be/${id}?si=abc`,
    `https://www.youtube.com/shorts/${id}`,
    `https://www.youtube.com/live/${id}?feature=share`,
    `https://www.youtube-nocookie.com/embed/${id}`,
  ])
    assert.equal(ytVideoId(u), id, u);
  for (const u of [
    'https://www.youtube.com/',
    'https://www.youtube.com/@channel',
    'https://www.youtube.com/watch?v=short',
    'https://www.youtube.com/results?search_query=x',
    `https://example.com/watch?v=${id}`,
    `https://notyoutube.com/watch?v=${id}`,
    'not a url',
  ])
    assert.equal(ytVideoId(u), '', u);
});

// A trimmed copy of what the helper's "info" returns for a 1080p60 video.
const INFO = {
  duration: 200,
  formats: [
    { id: 'sb0', ext: 'mhtml', protocol: 'mhtml', vcodec: 'none', acodec: 'none', height: 90, width: 160 },
    { id: '139', ext: 'm4a', vcodec: 'none', acodec: 'mp4a.40.5', abr: 48, filesize: 1_200_000, protocol: 'https' },
    { id: '140', ext: 'm4a', vcodec: 'none', acodec: 'mp4a.40.2', abr: 129, filesize: 3_200_000, protocol: 'https' },
    { id: '140-drc', ext: 'm4a', vcodec: 'none', acodec: 'mp4a.40.2', abr: 130, filesize: 3_300_000, protocol: 'https', note: 'DRC' },
    { id: '251', ext: 'webm', vcodec: 'none', acodec: 'opus', abr: 135, filesize: 3_400_000, protocol: 'https' },
    { id: '18', ext: 'mp4', vcodec: 'avc1.42001E', acodec: 'mp4a.40.2', height: 360, width: 640, fps: 25, filesize: 9_000_000, protocol: 'https' },
    { id: '134', ext: 'mp4', vcodec: 'avc1.4d401e', acodec: 'none', height: 360, width: 640, fps: 25, filesize: 5_000_000, protocol: 'https' },
    { id: '243', ext: 'webm', vcodec: 'vp9', acodec: 'none', height: 360, width: 640, fps: 25, filesize: 4_000_000, protocol: 'https' },
    { id: '299', ext: 'mp4', vcodec: 'avc1.64002a', acodec: 'none', height: 1080, width: 1920, fps: 60, filesize: 80_000_000, protocol: 'https' },
    { id: '303', ext: 'webm', vcodec: 'vp9', acodec: 'none', height: 1080, width: 1920, fps: 60, filesize: 60_000_000, protocol: 'https' },
    { id: '399', ext: 'mp4', vcodec: 'av01.0.09M.08', acodec: 'none', height: 1080, width: 1920, fps: 60, filesize: 50_000_000, protocol: 'https', dynamicRange: 'SDR' },
    { id: '96', ext: 'mp4', vcodec: 'avc1.640028', acodec: 'mp4a.40.2', height: 1080, width: 1920, fps: 60, protocol: 'm3u8_native' },
  ],
};

test('ytChoices: one row per height, best first, then MP3 and M4A', () => {
  const c = ytChoices(INFO);
  assert.deepEqual(
    c.map((x) => x.key),
    ['v1080', 'v360', 'mp3', 'm4a'],
  );
  const [hd, sd, mp3, m4a] = c;
  assert.equal(hd.label, '1080p60');
  assert.equal(hd.detail, 'MP4 · H.264');
  assert.equal(hd.size, 80_000_000 + 3_200_000, 'H.264 video + best plain M4A');
  assert.equal(sd.label, '360p');
  assert.equal(sd.size, 9_000_000, 'muxed format 18 counts once (bigger H.264 wins the tie)');
  assert.equal(mp3.format, 'mp3');
  assert.equal(mp3.size, Math.round((200 * MP3_KBPS * 1000) / 8));
  assert.equal(m4a.format, 'm4a');
  assert.equal(m4a.size, 3_200_000, 'the DRC copy is not used');
  assert.match(m4a.detail, /129 kbps/);
});

test('ytChoices: without the H.264 preference the size follows AV1 + Opus', () => {
  const hd = ytChoices(INFO, { preferH264: false })[0];
  assert.equal(hd.detail, 'MP4 · AV1');
  assert.equal(hd.size, 50_000_000 + 3_400_000);
});

test('ytChoices: portrait video is labelled by its short side, unknown sizes are 0', () => {
  const c = ytChoices({
    formats: [
      { id: '1', vcodec: 'avc1', acodec: 'none', height: 1920, width: 1080, fps: 30 },
      { id: '2', vcodec: 'none', acodec: 'opus', abr: 120 },
    ],
  });
  assert.equal(c[0].label, '1080p');
  assert.equal(c[0].key, 'v1920');
  assert.equal(c[0].size, 0);
  assert.equal(c[1].size, 0, 'no duration: MP3 size unknown');
  assert.equal(c[2].detail, 'Âm thanh gốc · 120 kbps');
  assert.deepEqual(ytChoices({}), []);
  assert.deepEqual(ytChoices(null), []);
});

test('ytError: plain Vietnamese words for common YouTube failures', () => {
  assert.match(ytError("ERROR: [youtube] dQw4w9WgXcQ: Sign in to confirm you're not a bot"), /không phải bot/);
  assert.match(ytError('ERROR: [youtube] dQw4w9WgXcQ: Sign in to confirm your age'), /độ tuổi/);
  assert.match(ytError('ERROR: [youtube] dQw4w9WgXcQ: Private video. Sign in if you have access'), /riêng tư/);
  assert.match(ytError('ERROR: [youtube] dQw4w9WgXcQ: Join this channel to get access to members-only content'), /hội viên/);
  assert.match(ytError('ERROR: [youtube] dQw4w9WgXcQ: Video unavailable'), /không xem được/);
  assert.match(ytError('ERROR: [youtube] dQw4w9WgXcQ: Requested format is not available. Use --list-formats'), /chất lượng/);
  assert.match(ytError('ERROR: unable to download video data: HTTP Error 403: Forbidden'), /403/);
  assert.equal(ytError('ERROR: [youtube] dQw4w9WgXcQ: something odd'), 'something odd');
  assert.ok(ytError(''));
});

test('NEEDS_LOGIN: only errors that signed-in cookies can solve', () => {
  assert.ok(NEEDS_LOGIN.test('Sign in to confirm your age'));
  assert.ok(NEEDS_LOGIN.test('Private video. Sign in if you have access'));
  assert.ok(NEEDS_LOGIN.test('members-only content'));
  assert.ok(!NEEDS_LOGIN.test('Video unavailable'));
  assert.ok(!NEEDS_LOGIN.test('HTTP Error 403: Forbidden'));
});
