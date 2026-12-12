import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import '../extension/content/social.js';
import { parseMetaCdn, decodeEfg, heightFromTag, widthFromTag, platformOf } from '../extension/lib/meta.js';
import { parseMPDSummary } from '../extension/lib/dash.js';
import { muxFmp4, boxes, MuxError } from '../extension/lib/mp4mux.js';
import { ingestRecord, ingestNetwork, isSocialTrackPath, pOf as o_p } from '../extension/background/social.js';
import { fbStoryGraphql, igStoryJson, xTweetJson, tiktokHtmlData, metaUrl, fbMpd } from './fixtures/social.mjs';

const SOC = globalThis[Symbol.for('pmt.social')];

test('extractor: Facebook story GraphQL (two streamed lines, for(;;) prefix)', () => {
  const { text, urls } = fbStoryGraphql();
  for (const body of [text, `for (;;);${text}`]) {
    const recs = SOC.fromText(body);
    assert.equal(recs.length, 1);
    const r = recs[0];
    assert.equal(r.id, '1122334455');
    assert.equal(r.owner, 'Lan Nguyen');
    assert.equal(r.duration, 6);
    assert.match(r.thumb, /thumb\.jpg/);
    assert.deepEqual(r.muxed.map((m) => m.url), [urls.hd, urls.sd]);
    assert.equal(r.manifests.length, 1);
    assert.equal(r.manifests[0].type, 'dash');
  }
});

test('extractor: Instagram story, X tweet, TikTok item', () => {
  const ig = SOC.extract([igStoryJson().obj]);
  assert.equal(ig.length, 1);
  assert.equal(ig[0].id, '3300000000000000001');
  assert.equal(ig[0].owner, 'minh.travel');
  assert.equal(ig[0].muxed[0].h, 1280);
  assert.equal(ig[0].manifests.length, 1);

  const x = SOC.extract([xTweetJson()]);
  assert.equal(x.length, 1);
  assert.equal(x[0].id, '1800000000000000001');
  assert.equal(x[0].owner, 'pmt_test');
  assert.equal(x[0].duration, 12);
  assert.deepEqual(x[0].muxed.map((m) => m.h), [270, 720, 1080]);
  assert.equal(x[0].manifests[0].type, 'hls');

  const tt = SOC.fromText(JSON.stringify(tiktokHtmlData()));
  assert.equal(tt.length, 1);
  assert.equal(tt[0].owner, 'bepnha');
  assert.equal(tt[0].title, 'Món ngon #food');
  assert.ok(!tt[0].muxed.some((m) => /watermarked/.test(m.url)), 'watermarked downloadAddr is skipped');
  assert.equal(tt[0].muxed.find((m) => m.q === 'play').h, 1920, 'playAddr gets the video size');
  assert.ok(tt[0].muxed.some((m) => /hd1080/.test(m.url) && m.size === 4500000));
});

test('extractor: precheck skips unrelated JSON; platformOf', () => {
  assert.deepEqual(SOC.fromText('{"data":{"viewer":{"id":"1","name":"x"}}}'), []);
  assert.deepEqual(SOC.fromText('not json at all'), []);
  assert.equal(SOC.platformOf('www.facebook.com'), 'fb');
  assert.equal(platformOf('web.facebook.com'), 'fb');
  assert.equal(platformOf('www.instagram.com'), 'ig');
  assert.equal(platformOf('www.threads.com'), 'th');
  assert.equal(platformOf('x.com'), 'x');
  assert.equal(platformOf('www.tiktok.com'), 'tt');
  assert.equal(platformOf('notfacebook.com'), '');
});

test('meta CDN: efg decode, track type, height, range params', () => {
  const v = metaUrl({ file: 'a', tag: 'dash_vp9-basic-gen2_1080p', asset: '123' });
  const info = parseMetaCdn(`${v}&bytestart=1000&byteend=2000`);
  assert.equal(info.track, 'video');
  assert.equal(info.asset, '123');
  assert.equal(info.height, 1080);
  assert.equal(info.codec, 'vp9');
  assert.equal(info.ranged, true);
  assert.equal(info.rangeStart, 1000);
  assert.ok(!/bytestart|byteend/.test(info.base));
  assert.equal(parseMetaCdn(metaUrl({ file: 'b', tag: 'dash_ln_heaac_vbr3_audio', asset: '1' })).track, 'audio');
  assert.equal(parseMetaCdn(metaUrl({ file: 'c', tag: 'progressive_h264-basic-gen2_720p', asset: '1' })).track, 'muxed');
  assert.equal(parseMetaCdn('https://video.xx.fbcdn.net/v/t42/x.mp4?oh=1').track, 'unknown');
  assert.equal(parseMetaCdn('https://scontent.xx.fbcdn.net/v/t39/photo.jpg'), null);
  assert.equal(parseMetaCdn('https://example.com/a.mp4'), null);
  assert.equal(decodeEfg('%%%'), null);
  assert.equal(heightFromTag('xpv_progressive.FACEBOOK..C3.1280.dash_h264-basic-gen2_720p'), 720);
  assert.equal(heightFromTag('dash_r2av1-r1gen2vp9-adv_q90'), 0);
  assert.equal(widthFromTag('xpv_progressive.INSTAGRAM.CLIPS.C3.720.dash_baseline_1_v1'), 720);
  assert.equal(heightFromTag('xpv_progressive.INSTAGRAM.CLIPS.C3.720.dash_baseline_1_v1'), 0);
});

test('DASH: BaseURL per track, entities decoded, relative URLs resolved', () => {
  const { urls } = fbStoryGraphql();
  const mpd = parseMPDSummary(fbMpd({ v1080: urls.v1080, v720: urls.v720, audio: urls.audio }));
  assert.equal(mpd.video[0].height, 1080);
  assert.equal(mpd.video[0].url, urls.v1080);
  assert.equal(mpd.video[0].quality, '1080p');
  assert.equal(mpd.audio[0].url, urls.audio);
  const rel = parseMPDSummary(
    '<MPD><BaseURL>media/</BaseURL><Period><AdaptationSet mimeType="video/mp4"><Representation id="1" height="480" bandwidth="1"><BaseURL>v480.mp4?a=1&amp;b=2</BaseURL></Representation></AdaptationSet></Period></MPD>',
    'https://cdn.test/x/manifest.mpd',
  );
  assert.equal(rel.video[0].url, 'https://cdn.test/x/media/v480.mp4?a=1&b=2');
  const seg = parseMPDSummary(
    '<MPD><Period><AdaptationSet mimeType="video/mp4"><SegmentTemplate media="$Number$.m4s"/><Representation id="1" height="720" bandwidth="1"><BaseURL>https://c/x/</BaseURL></Representation></AdaptationSet></Period></MPD>',
  );
  assert.equal(seg.video[0].url, '', 'segmented tracks are not single files');
});

test('service worker: JSON records and CDN requests merge into one item per video', async () => {
  const t = { items: new Map(), children: new Set() };
  const { text, urls } = fbStoryGraphql();
  // The player requests the 720p track first (before the JSON arrives).
  const net = ingestNetwork(t, { url: `${urls.v720}&bytestart=900&byteend=5000`, mime: 'video/mp4', size: 500000, initiator: 'https://www.facebook.com' });
  assert.equal(net.platform, 'fb');
  assert.equal(net.video.length, 1);
  assert.equal(net.video[0].p, 720, 'label from the URL until the JSON gives the frame size');
  assert.ok(net.active > 0, 'later range marks playback');
  // A plain video item for the same file is hidden.
  t.items.set('plain', { id: 'plain', kind: 'video', url: urls.v720.split('?')[0] });
  for (const rec of SOC.fromText(text)) await ingestRecord(t, rec, 'fb', 'https://www.facebook.com/stories/1/');
  const social = [...t.items.values()].filter((i) => i.kind === 'social');
  assert.equal(social.length, 1, 'network item and JSON record are one video');
  const it = social[0];
  assert.equal(it.owner, 'Lan Nguyen');
  assert.deepEqual(it.video.map((v) => v.h), [1080, 720]);
  assert.equal(o_p(it.video[1]), 720);
  assert.equal(it.video[1].size, 500000, 'size seen on the network is kept');
  assert.equal(it.audio.length, 1);
  assert.equal(it.muxed.length, 2);
  assert.equal(t.items.get('plain').hidden, true);
  assert.equal(isSocialTrackPath(t, urls.audio), true);

  // Audio request without JSON for another video: separate item.
  const other = metaUrl({ file: 'zz', tag: 'dash_ln_heaac_vbr3_audio', asset: '555' });
  const o = ingestNetwork(t, { url: `${other}&bytestart=0&byteend=100`, initiator: 'https://www.facebook.com' });
  assert.notEqual(o.id, it.id);
  assert.equal(o.active, 0, 'first range alone may be a preload');
});

test('service worker: Instagram DASH manifest gives video + audio tracks', async () => {
  const t = { items: new Map(), children: new Set() };
  const { obj, urls } = igStoryJson();
  const [rec] = SOC.extract([obj]);
  const it = await ingestRecord(t, rec, 'ig', 'https://www.instagram.com/stories/minh.travel/');
  assert.equal(it.platform, 'ig');
  assert.equal(it.video[0].url, urls.v1080);
  assert.deepEqual([it.video[0].w, it.video[0].h], [1080, 1920]);
  assert.equal(it.audio[0].url, urls.audio);
  assert.equal(it.muxed[0].h, 1280);
  assert.equal(it.thumb.includes('igthumb'), true);
  // A progressive URL seen only on the network, labelled C3.720: frame shape comes from the DASH tracks.
  const extra = metaUrl({ host: 'scontent-hkg4-1.cdninstagram.com', file: 'ignet', tag: 'xpv_progressive.INSTAGRAM.CLIPS.C3.720.dash_baseline_1_v1', asset: '5566', client: 'ig' });
  const it2 = ingestNetwork(t, { url: extra, initiator: 'https://www.instagram.com' });
  const m = it2.muxed.find((x) => x.url.includes('ignet'));
  assert.deepEqual([m.w, m.h], [720, 1280]);
});

test('mp4mux: rejects non-MP4 and non-fragmented input', () => {
  assert.throws(() => muxFmp4(new Uint8Array(64), new Uint8Array(64)), (e) => e instanceof MuxError && e.code === 'NO_MOOV');
});

// Real files from ffmpeg, when it is installed (helper/bin, PATH or PMT_FFMPEG).
function findFfmpeg() {
  const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const dirs = [process.env.PMT_FFMPEG_DIR, path.join(import.meta.dirname, '..', 'helper', 'bin'), ...(process.env.PATH || '').split(path.delimiter)];
  for (const d of dirs) if (d && fs.existsSync(path.join(d, exe))) return path.join(d, exe);
  return null;
}
const ffmpeg = findFfmpeg();

test('mp4mux: joins ffmpeg-made DASH tracks; ffprobe sees both streams', { skip: !ffmpeg && 'ffmpeg not found' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmt-mux-'));
  const f = (n) => path.join(dir, n);
  const run = (args) => execFileSync(ffmpeg, ['-v', 'error', '-y', ...args], { stdio: 'pipe' });
  run(['-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=25', '-t', '4', '-c:v', 'libx264', '-g', '25', '-pix_fmt', 'yuv420p', '-f', 'mp4', '-movflags', '+dash+global_sidx', f('v.mp4')]);
  run(['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '4', '-c:a', 'aac', '-f', 'mp4', '-movflags', '+dash+global_sidx', f('a.mp4')]);
  run(['-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=25', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', f('plain.mp4')]);
  const out = muxFmp4(fs.readFileSync(f('v.mp4')), fs.readFileSync(f('a.mp4')));
  fs.writeFileSync(f('out.mp4'), Buffer.concat(out.parts.map((p) => Buffer.from(p.buffer, p.byteOffset, p.byteLength))));
  assert.ok(Math.abs(out.duration - 4) < 0.2, `duration ${out.duration}`);
  const top = boxes(fs.readFileSync(f('out.mp4'))).map((b) => b.type);
  assert.deepEqual(top.slice(0, 2), ['ftyp', 'moov']);
  assert.ok(!top.includes('sidx'));
  const probe = execFileSync(ffmpeg.replace(/ffmpeg(\.exe)?$/, 'ffprobe$1'), ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', f('out.mp4')]).toString();
  assert.deepEqual(probe.trim().split(/\r?\n/).sort(), ['audio', 'video']);
  execFileSync(ffmpeg, ['-v', 'error', '-i', f('out.mp4'), '-f', 'null', '-']); // decodes without errors
  assert.throws(() => muxFmp4(fs.readFileSync(f('plain.mp4')), fs.readFileSync(f('a.mp4'))), (e) => e.code === 'NOT_FRAGMENTED');
  fs.rmSync(dir, { recursive: true, force: true });
});
