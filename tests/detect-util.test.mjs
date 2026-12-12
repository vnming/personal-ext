import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify, sniffPlaylist } from '../extension/lib/detect.js';
import { upgradeImageUrl } from '../extension/lib/imgup.js';
import { sanitizeFilename, formatBytes, formatDuration, stripRangeParams, extFromUrl, baseNameFromUrl, hashId, mapLimit, downloadsRootFrom, joinPath } from '../extension/lib/util.js';
import { versionAtLeast, cleanSubdir } from '../extension/lib/save-ui.js';

const c = (url, mime, extra = {}) => classify({ url, mime, ...extra })?.kind ?? null;

test('classify: playlists by mime or extension', () => {
  assert.equal(c('https://a.test/x/master.m3u8', 'application/vnd.apple.mpegurl'), 'hls');
  assert.equal(c('https://a.test/x/master.m3u8?t=1', 'application/octet-stream'), 'hls');
  assert.equal(c('https://a.test/api/stream', 'application/x-mpegURL'), 'hls');
  assert.equal(c('https://a.test/x/manifest.mpd', 'application/dash+xml'), 'dash');
  assert.equal(c('https://a.test/x/manifest.mpd', 'text/xml'), 'dash');
});

test('classify: segments are ignored', () => {
  assert.equal(c('https://a.test/seg-12.ts', 'video/mp2t'), null);
  assert.equal(c('https://a.test/chunk_5.m4s', 'video/iso.segment'), null);
  assert.equal(c('https://a.test/v/segment-3.mp4', 'video/mp4', { size: 900000 }), null);
  assert.equal(c('https://a.test/v/init.mp4', 'video/mp4'), null);
});

test('classify: direct files, size thresholds, status', () => {
  assert.equal(c('https://a.test/movie.mp4', 'video/mp4', { size: 5e6 }), 'video');
  assert.equal(c('https://a.test/movie.mp4', 'video/mp4', { size: 1000 }), null);
  assert.equal(c('https://a.test/dl?id=1', 'application/octet-stream'), null);
  assert.equal(c('https://a.test/file.webm', 'application/octet-stream', { size: 4e6 }), 'video');
  assert.equal(c('https://a.test/song.mp3', 'audio/mpeg', { size: 3e6 }), 'audio');
  assert.equal(c('https://a.test/movie.mp4', 'video/mp4', { size: 5e6, status: 404 }), null);
  assert.equal(c('blob:https://a.test/123', 'video/mp4'), null);
});

test('classify: network images need type image and enough bytes', () => {
  assert.equal(c('https://a.test/p.jpg', 'image/jpeg', { type: 'image', size: 200000 }), 'image');
  assert.equal(c('https://a.test/p.jpg', 'image/jpeg', { type: 'image', size: 2000 }), null);
  assert.equal(c('https://a.test/p.jpg', 'image/jpeg', { type: 'xmlhttprequest', size: 200000 }), null);
});

test('classify: YouTube googlevideo is flagged for yt-dlp', () => {
  assert.equal(c('https://rr3---sn-abc.googlevideo.com/videoplayback?itag=137', 'application/vnd.yt-ump'), 'yt');
});

test('sniffPlaylist', () => {
  assert.equal(sniffPlaylist('  #EXTM3U\n#EXTINF'), 'hls');
  assert.equal(sniffPlaylist('<?xml version="1.0"?><MPD xmlns="x">'), 'dash');
  assert.equal(sniffPlaylist('{"a":1}'), null);
});

test('upgradeImageUrl heuristics', () => {
  assert.equal(upgradeImageUrl('https://pbs.twimg.com/media/abc?format=jpg&name=small'), 'https://pbs.twimg.com/media/abc?format=jpg&name=orig');
  assert.equal(upgradeImageUrl('https://pbs.twimg.com/media/abc?format=jpg&name=orig'), null);
  assert.equal(upgradeImageUrl('https://lh3.googleusercontent.com/abc=w400-h300'), 'https://lh3.googleusercontent.com/abc=s0');
  assert.equal(upgradeImageUrl('https://i.pinimg.com/236x/aa/bb/cc.jpg'), 'https://i.pinimg.com/originals/aa/bb/cc.jpg');
  assert.equal(upgradeImageUrl('https://blog.test/wp-content/uploads/2024/01/photo-300x200.jpg'), 'https://blog.test/wp-content/uploads/2024/01/photo.jpg');
  assert.equal(upgradeImageUrl('https://cdn.shopify.com/s/files/1/products/shoe_300x.jpg?v=1'), 'https://cdn.shopify.com/s/files/1/products/shoe.jpg?v=1');
  assert.equal(upgradeImageUrl('https://i0.wp.com/site.test/a.jpg?resize=300%2C200'), 'https://i0.wp.com/site.test/a.jpg');
  assert.equal(upgradeImageUrl('https://example.com/photo.jpg'), null);
  assert.equal(upgradeImageUrl('data:image/png;base64,AAA'), null);
});

test('sanitizeFilename', () => {
  assert.equal(sanitizeFilename('a/b:c*d?"e<f>|g'), 'a b c d e f g');
  assert.equal(sanitizeFilename('  ..hidden.  '), 'hidden');
  assert.equal(sanitizeFilename('CON'), '_CON');
  assert.equal(sanitizeFilename(''), 'file');
  assert.equal(sanitizeFilename('Video hay nhất – Tiếng Việt'), 'Video hay nhất – Tiếng Việt');
  assert.equal(Array.from(sanitizeFilename('😀'.repeat(200), 10)).length, 10);
  assert.equal(sanitizeFilename('100% ~ done'), '100 done');
});

test('format helpers', () => {
  assert.equal(formatBytes(0), '');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(50 * 1024 * 1024), '50 MB');
  assert.equal(formatDuration(65), '1:05');
  assert.equal(formatDuration(3725), '1:02:05');
});

test('url helpers', () => {
  assert.equal(stripRangeParams('https://v.test/a.mp4?x=1&bytestart=0&byteend=99'), 'https://v.test/a.mp4?x=1');
  assert.equal(stripRangeParams('https://v.test/a.mp4?x=1'), 'https://v.test/a.mp4?x=1');
  assert.equal(extFromUrl('https://a.test/p/IMG_1.JPG?x=1'), 'jpg');
  assert.equal(extFromUrl('data:image/webp;base64,AAA'), 'webp');
  assert.equal(baseNameFromUrl('https://a.test/p/My%20Photo.png'), 'My Photo');
  assert.equal(hashId('abc'), hashId('abc'));
  assert.notEqual(hashId('abc'), hashId('abd'));
});

test('mapLimit keeps order and limits concurrency', async () => {
  let active = 0;
  let peak = 0;
  const out = await mapLimit([1, 2, 3, 4, 5, 6], 2, async (x) => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    return x * 2;
  });
  assert.deepEqual(out, [2, 4, 6, 8, 10, 12]);
  assert.equal(peak, 2);
});

test('save location: Downloads root learned from a finished download', () => {
  assert.equal(downloadsRootFrom('C:\\Users\\a\\Downloads\\PMT\\x.com\\v (1).mp4', 'PMT/x.com/v.mp4'), 'C:\\Users\\a\\Downloads');
  assert.equal(downloadsRootFrom('D:\\Tai ve\\pmt\\X.COM\\v.mp4', 'PMT/x.com/v.mp4'), 'D:\\Tai ve');
  assert.equal(downloadsRootFrom('/home/a/Downloads/PMT/s/v.mp4', 'PMT/s/v.mp4'), '/home/a/Downloads');
  assert.equal(downloadsRootFrom('E:\\Other\\v.mp4', 'PMT/s/v.mp4'), '', 'saved elsewhere (Save as)');
  assert.equal(downloadsRootFrom('', 'a.mp4'), '');
  assert.equal(joinPath('C:\\Users\\a\\Downloads\\', 'PMT', '', 'x'), 'C:\\Users\\a\\Downloads\\PMT\\x');
  assert.equal(joinPath('/home/a', 'PMT'), '/home/a/PMT');
});

test('save location: helper version gate and sub-folder names', () => {
  assert.equal(versionAtLeast('0.2.0', '0.2.0'), true);
  assert.equal(versionAtLeast('0.10.0', '0.2.0'), true);
  assert.equal(versionAtLeast('0.1.9', '0.2.0'), false);
  assert.equal(versionAtLeast('', '0.2.0'), false);
  assert.equal(cleanSubdir(' Video/Mạng xã hội: 2026 '), 'Video Mạng xã hội 2026');
  assert.equal(cleanSubdir('..\\'), 'PMT');
  assert.equal(cleanSubdir('.ẩn.'), 'ẩn');
  assert.equal(cleanSubdir(''), 'PMT');
});
