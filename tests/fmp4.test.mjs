import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assembleMp4, readInit, indexFragments, orderFragments, coveredSeconds, gaps } from '../extension/lib/fmp4.js';
import { boxes, children, child, u32, u64 } from '../extension/lib/mp4mux.js';

// ---------------------------------------------------------------- tiny fMP4 builder
const be32 = (v) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
const be64 = (v) => [...be32(Math.floor(v / 2 ** 32)), ...be32(v % 2 ** 32)];
const str = (s) => [...s].map((c) => c.charCodeAt(0));
const box = (type, ...parts) => {
  const body = parts.flat(Infinity);
  return [...be32(8 + body.length), ...str(type), ...body];
};
const full = (type, version, flags, ...parts) => box(type, [version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255], ...parts);
const zeros = (n) => new Array(n).fill(0);

function initSeg({ id = 1, timescale, handler, width = 0 }) {
  const mvhd = full('mvhd', 0, 0, zeros(8), be32(1000), be32(0), be32(0x10000), [1, 0], zeros(10), zeros(36), zeros(24), be32(id + 1));
  const tkhd = full('tkhd', 0, 3, zeros(8), be32(id), zeros(4), be32(0), zeros(8), zeros(8), zeros(36), be32(width << 16), be32(0));
  const mdhd = full('mdhd', 0, 0, zeros(8), be32(timescale), be32(0), zeros(4));
  const hdlr = full('hdlr', 0, 0, zeros(4), str(handler), zeros(12), [0]);
  const trak = box('trak', tkhd, box('mdia', mdhd, hdlr, box('minf')));
  const mvex = box('mvex', full('trex', 0, 0, be32(id), be32(1), be32(0), be32(0), be32(0)));
  return Uint8Array.from([...box('ftyp', str('iso6'), be32(0), str('iso6')), ...box('moov', mvhd, trak, mvex)]);
}

function fragment({ id = 1, seq, time, durations, payload }) {
  const trun = (offset) => full('trun', 0, 0x101, be32(durations.length), be32(offset), durations.map(be32));
  const traf = (offset) => box('traf', full('tfhd', 0, 0x20000, be32(id)), full('tfdt', 1, 0, be64(time)), trun(offset));
  const moofLen = box('moof', full('mfhd', 0, 0, be32(seq)), traf(0)).length;
  const moof = box('moof', full('mfhd', 0, 0, be32(seq)), traf(moofLen + 8));
  return Uint8Array.from([...moof, ...box('mdat', payload)]);
}

const blob = (...chunks) => new Blob(chunks);
const toBytes = async (parts) => new Uint8Array(await new Blob(parts).arrayBuffer());

/** Fragments of an output file: [{trackId, sec, seq, payload}] using the moov timescales. */
function readOut(b) {
  const top = boxes(b);
  const moov = top.find((x) => x.type === 'moov');
  const scales = new Map(
    children(b, moov)
      .filter((x) => x.type === 'trak')
      .map((trak) => {
        const tkhd = child(b, trak, 'tkhd');
        const mdhd = child(b, child(b, trak, 'mdia'), 'mdhd');
        return [u32(b, tkhd.start + 20), u32(b, mdhd.start + 20)];
      }),
  );
  const out = [];
  for (let i = 0; i < top.length; i++) {
    if (top[i].type !== 'moof') continue;
    const moof = top[i];
    const traf = child(b, moof, 'traf');
    const id = u32(b, child(b, traf, 'tfhd').start + 12);
    const tfdt = child(b, traf, 'tfdt');
    const mdat = top[i + 1];
    out.push({ id, sec: u64(b, tfdt.start + 12) / scales.get(id), seq: u32(b, child(b, moof, 'mfhd').start + 12), payload: [...b.subarray(mdat.start + 8, mdat.end)] });
  }
  return { top: top.map((x) => x.type), traks: scales.size, ids: [...scales.keys()], frags: out };
}

test('fmp4: index, order and de-duplicate fragments appended out of order', async () => {
  const init = readInit(initSeg({ timescale: 1000, handler: 'vide', width: 1280 }));
  assert.equal(init.kind, 'video');
  const f = (n) => fragment({ seq: n + 1, time: n * 1000, durations: [500, 500], payload: [n, n, n] });
  // Player order: 2, 0, 1, 2 again, 3 — and the last chunk is cut in the middle of a box.
  const cut = f(4).slice(0, 20);
  const frags = await indexFragments(blob(f(2), f(0), f(1), f(2), f(3), cut), init);
  assert.equal(frags.length, 5);
  const ordered = orderFragments(frags);
  assert.deepEqual(ordered.map((x) => x.sec), [0, 1, 2, 3]);
  assert.equal(coveredSeconds(ordered), 4);
  assert.deepEqual(gaps(ordered), []);
  assert.deepEqual(gaps(orderFragments(await indexFragments(blob(f(0), f(3)), init))), [[1, 3]]);
});

test('fmp4: joins a video and an audio track; picks the generation that covers most', async () => {
  const vInit = initSeg({ timescale: 1000, handler: 'vide', width: 1280 });
  const lowInit = initSeg({ timescale: 1000, handler: 'vide', width: 640 });
  const aInit = initSeg({ timescale: 48000, handler: 'soun' });
  const v = (n) => fragment({ seq: n + 1, time: n * 1000, durations: [1000], payload: [0x56, n] });
  const a = (n) => fragment({ seq: n + 1, time: n * 48000, durations: [24000, 24000], payload: [0x41, n] });
  const out = await assembleMp4([
    { kind: 'video', gens: [{ init: lowInit, data: blob(v(0)) }, { init: vInit, data: blob(v(1), v(0), v(2), v(1)) }] },
    { kind: 'audio', gens: [{ init: aInit, data: blob(a(0), a(2), a(1)) }] },
  ]);
  assert.equal(out.ext, 'mp4');
  assert.equal(out.duration, 3);
  assert.equal(out.covered, 3);
  const b = await toBytes(out.parts);
  assert.equal(b.length, out.size);
  const r = readOut(b);
  assert.deepEqual(r.top.slice(0, 2), ['ftyp', 'moov']);
  assert.deepEqual(r.ids, [1, 2], 'audio renumbered to track 2');
  assert.deepEqual(
    r.frags.map((x) => `${x.id}@${x.sec}`),
    ['1@0', '2@0', '1@1', '2@1', '1@2', '2@2'],
  );
  assert.deepEqual(r.frags.map((x) => x.seq), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(r.frags.map((x) => x.payload[1]), [0, 0, 1, 1, 2, 2]);
  // The 1280-wide generation won: its tkhd width is in the output.
  const trak = children(b, boxes(b).find((x) => x.type === 'moov')).find((x) => x.type === 'trak');
  assert.equal(u32(b, child(b, trak, 'tkhd').start + 84) >>> 16, 1280);
});

test('fmp4: refuses DRM and empty input', async () => {
  const enc = initSeg({ timescale: 1000, handler: 'vide' });
  const withPssh = Uint8Array.from([...enc, ...box('pssh', zeros(8))]);
  // pssh outside moov is not looked at; put one inside a moov copy instead.
  const moovAt = boxes(enc).find((x) => x.type === 'moov');
  const drm = Uint8Array.from([...enc.subarray(0, moovAt.start), ...box('moov', [...enc.subarray(moovAt.start + 8, moovAt.end)], box('pssh', zeros(8)))]);
  assert.ok(withPssh.length);
  await assert.rejects(assembleMp4([{ kind: 'video', gens: [{ init: drm, data: blob(fragment({ seq: 1, time: 0, durations: [1], payload: [1] })) }] }]), (e) => e.code === 'DRM');
  await assert.rejects(assembleMp4([{ kind: 'video', gens: [{ init: enc, data: blob() }] }]), (e) => e.code === 'NO_FRAGMENTS');
});

// ---------------------------------------------------------------- real segments from ffmpeg
function findFfmpeg() {
  const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const dirs = [process.env.PMT_FFMPEG_DIR, path.join(import.meta.dirname, '..', 'helper', 'bin'), ...(process.env.PATH || '').split(path.delimiter)];
  for (const d of dirs) if (d && fs.existsSync(path.join(d, exe))) return path.join(d, exe);
  return null;
}
const ffmpeg = findFfmpeg();

test('fmp4: DASH segments from ffmpeg, shuffled and duplicated, become one clean MP4', { skip: !ffmpeg && 'ffmpeg not found' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmt-fmp4-'));
  try {
    execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '6', '-c:v', 'libx264', '-g', '25', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-f', 'dash', '-seg_duration', '1', '-use_template', '1', '-use_timeline', '0', '-adaptation_sets', 'id=0,streams=v id=1,streams=a', 'm.mpd'], { stdio: 'pipe', cwd: dir }); // the dash muxer puts segments next to a relative path only
    const read = (n) => fs.readFileSync(path.join(dir, n));
    const chunks = (s) => fs.readdirSync(dir).filter((n) => n.startsWith(`chunk-stream${s}-`)).sort().map(read);
    const vc = chunks(0);
    const ac = chunks(1);
    assert.ok(vc.length >= 5 && ac.length >= 5);
    const shuffle = (a) => [a[2], a[0], a[1], ...a.slice(3), a[1], a[a.length - 1]];
    const out = await assembleMp4([
      { kind: 'video', gens: [{ init: read('init-stream0.m4s'), data: blob(...shuffle(vc)) }] },
      { kind: 'audio', gens: [{ init: read('init-stream1.m4s'), data: blob(...shuffle(ac)) }] },
    ]);
    const file = path.join(dir, 'out.mp4');
    fs.writeFileSync(file, await toBytes(out.parts));
    const probe = (args) => execFileSync(ffmpeg.replace(/ffmpeg(\.exe)?$/, 'ffprobe$1'), ['-v', 'error', ...args, file]).toString().trim();
    assert.deepEqual(probe(['-show_entries', 'stream=codec_type', '-of', 'csv=p=0']).split(/\r?\n/).sort(), ['audio', 'video']);
    assert.ok(Math.abs(Number(probe(['-show_entries', 'format=duration', '-of', 'csv=p=0'])) - 6) < 0.2);
    // Decode timestamps (B-frames make presentation order differ from file order).
    const dts = probe(['-select_streams', 'v', '-show_entries', 'packet=dts_time', '-of', 'csv=p=0']).split(/\r?\n/).map(Number);
    assert.equal(dts.length, 150, 'every frame once');
    assert.ok(dts.every((t, i) => i === 0 || t > dts[i - 1]), 'frames in order');
    execFileSync(ffmpeg, ['-v', 'error', '-i', file, '-f', 'null', '-']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
