import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanPick, elLabel, igCodeToId, linkIds, matchSocial, pickLink, streamsFor } from '../extension/lib/pick.js';

const one = (m) => cleanPick({ media: [m] }).media[0];

test('cleanPick: one media item keeps known fields with safe URLs and bounded sizes', () => {
  const p = one({
    kind: 'video',
    src: 'blob:https://a.example/1234',
    blob: true,
    poster: 'javascript:alert(1)',
    sources: Array.from({ length: 20 }, (_, i) => ({ url: `https://a.example/${i}.mp4`, label: `${i}p` })),
    thumb: 'data:image/png;base64,AAAA',
    links: ['https://www.facebook.com/watch/?v=123456789', 'file:///etc/passwd'],
    evil: 'x',
    duration: 'NaN',
    paused: false,
    under: 1,
  });
  assert.equal(p.kind, 'video');
  assert.equal(p.src, 'blob:https://a.example/1234');
  assert.equal(p.blob, true);
  assert.equal(p.poster, '');
  assert.equal(p.sources.length, 12);
  assert.equal(p.thumb, '', 'only JPEG frames from the picker');
  assert.deepEqual(p.links, ['https://www.facebook.com/watch/?v=123456789']);
  assert.equal(p.duration, 0);
  assert.equal(p.paused, false);
  assert.equal(p.under, true);
  assert.equal('evil' in p, false);

  const img = one({ kind: 'image', urls: [{ url: 'https://a.example/x.jpg', how: 'srcset', w: 800 }, { url: 'blob:https://a.example/9', how: 'img' }, { url: 'data:image/png;base64,AAAA', how: 'weird' }] });
  assert.deepEqual(
    img.urls.map((u) => [u.url.slice(0, 22), u.how]),
    [
      ['https://a.example/x.jp', 'srcset'],
      ['data:image/png;base64,', 'img'],
    ],
  );
  assert.equal(one({ kind: 'script' }).kind, 'video');
  assert.equal(one({ src: 'https://a.example/v.mp4', blob: true }).blob, false, 'blob flag needs a blob: URL');
});

test('cleanPick: element, path, depth and limits over the whole selection', () => {
  const big = `data:image/png;base64,${'A'.repeat(1.2e6)}`;
  const jpeg = `data:image/jpeg;base64,${'B'.repeat(100)}`;
  const p = cleanPick({
    title: 'T',
    el: { tag: 'div<script>', id: 'player', cls: ['a', 'b', 'c', 'd'], w: 640, h: 360 },
    path: Array.from({ length: 50 }, (_, i) => ({ tag: i ? 'div' : 'html', cls: [] })),
    depth: 99,
    media: [
      { kind: 'image', urls: [{ url: big }] },
      { kind: 'image', urls: [{ url: big }, { url: 'https://a.example/y.png' }] },
      ...Array.from({ length: 80 }, () => ({ kind: 'video', src: 'https://a.example/v.mp4', thumb: jpeg })),
    ],
  });
  assert.deepEqual(p.el, { tag: 'divscript', id: 'player', cls: ['a', 'b', 'c'], w: 640, h: 360 });
  assert.equal(p.path.length, 40);
  assert.equal(p.depth, 39, 'depth stays inside the path');
  assert.equal(p.media.length, 60);
  assert.equal(p.media[0].urls.length, 1);
  assert.deepEqual(p.media[1].urls.map((u) => u.url), ['https://a.example/y.png'], 'data: images capped at 2 MB in total');
  assert.equal(p.media.filter((m) => m.thumb).length, 6, 'at most 6 video frames');
  // Older pickers sent one media item at the top level.
  const old = cleanPick({ kind: 'video', src: 'https://a.example/v.mp4', title: 'x' });
  assert.equal(old.media.length, 1);
  assert.equal(old.media[0].src, 'https://a.example/v.mp4');
  assert.equal(old.el, null);
  assert.equal(elLabel(p.el), 'divscript#player.a.b.c');
  assert.equal(elLabel({ tag: 'video', id: '', cls: [] }), 'video');
});

test('igCodeToId decodes Instagram shortcodes', () => {
  assert.equal(igCodeToId('AAAAB'), '1');
  assert.equal(igCodeToId('AAABA'), '64');
  assert.equal(igCodeToId('AAAA_'), '63');
  // Long codes of private posts start with the 11 characters of the id.
  assert.equal(igCodeToId('AAAAAAAAABAxyzxyzxyzxyz'), '64');
  assert.equal(igCodeToId('a!b'), '');
});

test('linkIds finds ids in post links', () => {
  const ids = linkIds([
    'https://www.facebook.com/watch/?v=1234567890',
    'https://www.facebook.com/reel/98765432101',
    'https://www.tiktok.com/@user/video/7234567890123456789',
    'https://www.instagram.com/p/AAABA/',
    'not a url',
  ]);
  for (const id of ['1234567890', '98765432101', '7234567890123456789', 'AAABA', '64']) assert.ok(ids.has(id), id);
});

const soc = (id, extra = {}) => ({ id: `soc:${id}`, kind: 'social', keys: [`vid:fb:${id}`], muxed: [], video: [], duration: 0, active: 0, ...extra });

test('matchSocial: id from the post link wins', () => {
  const items = [soc('111111111', { duration: 30 }), soc('222222222', { duration: 30 })];
  const pick = { kind: 'video', blob: true, duration: 30, paused: true, links: ['https://www.facebook.com/watch/?v=222222222'] };
  assert.equal(matchSocial(items, pick)?.id, 'soc:222222222');
});

test('matchSocial: same file path (TikTok plays a direct URL)', () => {
  const items = [soc('1', { muxed: [{ url: 'https://v16.tiktokcdn.com/video/abc/?x=1' }] }), soc('2', { muxed: [{ url: 'https://v16.tiktokcdn.com/video/def/' }] })];
  const pick = { kind: 'video', blob: false, src: 'https://v16.tiktokcdn.com/video/def/?sig=9', paused: true };
  assert.equal(matchSocial(items, pick)?.id, 'soc:2');
});

test('matchSocial: length, recent playback, ties and images', () => {
  const now = 1e12;
  const items = [soc('1', { duration: 12.4 }), soc('2', { duration: 47.0 }), soc('3', { duration: 47.0, active: now - 5000 })];
  // Unique length.
  assert.equal(matchSocial(items, { kind: 'video', blob: true, duration: 12.5, paused: true }, now)?.id, 'soc:1');
  // Two of the same length, paused at 0: no way to tell.
  assert.equal(matchSocial(items, { kind: 'video', blob: true, duration: 47, paused: true, time: 0 }, now), null);
  // ...but the playing one is the item that played last.
  assert.equal(matchSocial(items, { kind: 'video', blob: true, duration: 47, paused: false }, now)?.id, 'soc:3');
  // Recent playback alone does not beat a clearly different length.
  assert.equal(matchSocial([soc('9', { duration: 200, active: now - 1000 })], { kind: 'video', blob: true, duration: 15, paused: false }, now), null);
  assert.equal(matchSocial(items, { kind: 'image', urls: [] }, now), null);
  assert.equal(matchSocial([], { kind: 'video' }, now), null);
});

test('pickLink: post link, then the video page, then links near the video', () => {
  assert.equal(pickLink({ links: ['https://a/reel/1'], pageLink: 'https://a/watch?v=2', near: ['https://a/p/3'] }), 'https://a/reel/1');
  assert.equal(pickLink({ links: [], pageLink: 'https://a/watch?v=2', near: ['https://a/p/3'] }), 'https://a/watch?v=2');
  assert.equal(pickLink({ links: [], pageLink: '', near: ['https://a/p/3'] }), 'https://a/p/3');
  assert.equal(pickLink({ links: [], near: [] }), '');
});

test('streamsFor: streams of the same frame with a fitting length', () => {
  const items = [
    { kind: 'hls', frameId: 0, url: 'm', hls: { type: 'master' } },
    { kind: 'hls', frameId: 0, url: 'short', hls: { duration: 30 } },
    { kind: 'hls', frameId: 0, url: 'long', hls: { duration: 600 } },
    { kind: 'dash', frameId: 3, url: 'other-frame', dash: { duration: 600 } },
    { kind: 'hls', frameId: 0, url: 'hidden', hidden: true },
    { kind: 'video', frameId: 0, url: 'file' },
  ];
  assert.deepEqual(streamsFor(items, { frameId: 0, duration: 600.4 }).map((i) => i.url), ['m', 'long']);
  assert.deepEqual(streamsFor(items, { frameId: 0, duration: 0 }).map((i) => i.url), ['m', 'short', 'long']);
  assert.deepEqual(streamsFor(items, { frameId: 3, duration: 600 }).map((i) => i.url), ['other-frame']);
});
