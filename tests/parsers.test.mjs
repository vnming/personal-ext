import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseM3U8, pickVariant, isFmp4 } from '../extension/lib/hls.js';
import { parseMPDSummary, parseISODuration } from '../extension/lib/dash.js';

const MASTER = `#EXTM3U
#EXT-X-VERSION:6
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="en",DEFAULT=YES,URI="audio/en.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.4d401e,mp4a.40.2",AUDIO="aud"
360/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5000000,AVERAGE-BANDWIDTH=4500000,RESOLUTION=1920x1080,FRAME-RATE=30,AUDIO="aud"
1080/index.m3u8?token=a,b
#EXT-X-STREAM-INF:BANDWIDTH=9000000,RESOLUTION=2560x1440,AUDIO="aud"
https://cdn.example.com/1440/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720,AUDIO="aud"
720/index.m3u8
`;

test('HLS master: variants sorted, absolute URLs, audio group', () => {
  const pl = parseM3U8(MASTER, 'https://site.test/v/master.m3u8');
  assert.equal(pl.type, 'master');
  assert.deepEqual(pl.variants.map((v) => v.height), [1440, 1080, 720, 360]);
  assert.equal(pl.variants[1].url, 'https://site.test/v/1080/index.m3u8?token=a,b');
  assert.equal(pl.variants[1].bandwidth, 4500000);
  assert.equal(pl.variants[0].url, 'https://cdn.example.com/1440/index.m3u8');
  assert.equal(pl.audios[0].url, 'https://site.test/v/audio/en.m3u8');
  assert.equal(pl.audios[0].default, true);
  assert.equal(pl.drm, false);
});

test('pickVariant caps at maxHeight, falls back to smallest above', () => {
  const pl = parseM3U8(MASTER, 'https://site.test/v/master.m3u8');
  assert.equal(pickVariant(pl.variants, 1080).height, 1080);
  assert.equal(pickVariant(pl.variants, 720).height, 720);
  assert.equal(pickVariant(pl.variants, 2160).height, 1440);
  assert.equal(pickVariant(pl.variants, 240).height, 360);
  assert.equal(pickVariant([{ url: 'a', bandwidth: 1 }, { url: 'b', bandwidth: 9 }], 1080).url, 'b');
});

test('HLS media: segments, byte ranges, map, endlist', () => {
  const pl = parseM3U8(
    `#EXTM3U
#EXT-X-TARGETDURATION:6
#EXT-X-MAP:URI="init.mp4",BYTERANGE="720@0"
#EXTINF:6.0,
#EXT-X-BYTERANGE:1000@720
media.mp4
#EXTINF:4.5,
#EXT-X-BYTERANGE:500
media.mp4
#EXT-X-ENDLIST`,
    'https://a.test/x/pl.m3u8',
  );
  assert.equal(pl.type, 'media');
  assert.equal(pl.segments.length, 2);
  assert.deepEqual(pl.segments[1].byterange, { length: 500, offset: 1720 });
  assert.equal(pl.map.url, 'https://a.test/x/init.mp4');
  assert.equal(pl.duration, 10.5);
  assert.equal(pl.endList, true);
  assert.equal(isFmp4(pl), true);
});

test('HLS: AES-128 is encrypted, SAMPLE-AES / FairPlay is DRM', () => {
  const aes = parseM3U8('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="k.bin"\n#EXTINF:5,\na.ts\n#EXT-X-ENDLIST', 'https://a.test/p.m3u8');
  assert.equal(aes.encrypted, true);
  assert.equal(aes.drm, false);
  assert.equal(isFmp4(aes), false);
  const fp = parseM3U8('#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://x",KEYFORMAT="com.apple.streamingkeydelivery"\n#EXTINF:5,\na.ts', 'https://a.test/p.m3u8');
  assert.equal(fp.drm, true);
  assert.equal(fp.endList, false);
});

test('HLS: rejects non-playlists', () => {
  assert.throws(() => parseM3U8('<html>', 'https://a.test/'));
});

test('DASH summary: tracks, duration, DRM, live', () => {
  const mpd = `<?xml version="1.0"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT1H2M3.5S">
 <Period>
  <AdaptationSet mimeType="video/mp4" contentType="video">
   <Representation id="v1" bandwidth="800000" width="640" height="360" codecs="avc1.4d401e"/>
   <Representation id="v3" bandwidth="6000000" width="1920" height="1080" codecs="avc1.640028"/>
   <Representation id="v2" bandwidth="2500000" width="1280" height="720" codecs="avc1.4d401f"/>
  </AdaptationSet>
  <AdaptationSet mimeType="audio/mp4" lang="en">
   <Representation id="a1" bandwidth="128000" codecs="mp4a.40.2"/>
  </AdaptationSet>
 </Period>
</MPD>`;
  const s = parseMPDSummary(mpd);
  assert.equal(s.duration, 3723.5);
  assert.equal(s.live, false);
  assert.equal(s.drm, false);
  assert.deepEqual(s.video.map((v) => v.height), [1080, 720, 360]);
  assert.equal(s.audio.length, 1);
  assert.equal(s.audio[0].lang, 'en');
  const drm = parseMPDSummary(mpd.replace('<Period>', '<Period><ContentProtection schemeIdUri="urn:uuid:edef8ba9"/>').replace('type="static"', 'type="dynamic"'));
  assert.equal(drm.drm, true);
  assert.equal(drm.live, true);
});

test('ISO 8601 durations', () => {
  assert.equal(parseISODuration('PT30S'), 30);
  assert.equal(parseISODuration('PT1M'), 60);
  assert.equal(parseISODuration('P1DT1S'), 86401);
  assert.equal(parseISODuration('garbage'), 0);
});
