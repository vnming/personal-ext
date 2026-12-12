// Joins a video-only and an audio-only fragmented MP4 (the DASH tracks Facebook,
// Instagram and others serve) into one fragmented MP4 with both tracks. No
// re-encoding: boxes are copied, track IDs renumbered and fragments interleaved by time.
// muxFmp4 works on whole files in memory (offscreen document, no ffmpeg). The helpers
// exported here are also used by lib/fmp4.js, which works on Blobs of any size.

export class MuxError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export const u32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
export const u64 = (b, o) => u32(b, o) * 2 ** 32 + u32(b, o + 4);
export const w32 = (b, o, v) => {
  b[o] = (v >>> 24) & 255;
  b[o + 1] = (v >>> 16) & 255;
  b[o + 2] = (v >>> 8) & 255;
  b[o + 3] = v & 255;
};
export const w64 = (b, o, v) => {
  w32(b, o, Math.floor(v / 2 ** 32));
  w32(b, o + 4, v % 2 ** 32);
};
export const fourcc = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);

/** Lists the boxes between start and end: [{type, start, end, hdr}]. */
export function boxes(b, start = 0, end = b.length) {
  const out = [];
  let p = start;
  while (p + 8 <= end) {
    let size = u32(b, p);
    const type = fourcc(b, p + 4);
    let hdr = 8;
    if (size === 1) {
      if (p + 16 > end) break;
      size = u64(b, p + 8);
      hdr = 16;
    } else if (size === 0) {
      size = end - p;
    }
    if (size < hdr || p + size > end) {
      out.push({ type, start: p, end, hdr, truncated: true });
      break;
    }
    out.push({ type, start: p, end: p + size, hdr });
    p += size;
  }
  return out;
}
export const children = (b, box) => boxes(b, box.start + box.hdr, box.end);
export const child = (b, box, type) => children(b, box).find((x) => x.type === type);

export function box(type, ...payload) {
  const size = 8 + payload.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(size);
  w32(out, 0, size);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  let o = 8;
  for (const p of payload) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function hasEncryption(b, moov) {
  const words = ['encv', 'enca', 'tenc', 'pssh', 'sinf'].map((w) => [...w].map((c) => c.charCodeAt(0)));
  for (let i = moov.start; i < moov.end - 4; i++) {
    for (const w of words) if (b[i] === w[0] && b[i + 1] === w[1] && b[i + 2] === w[2] && b[i + 3] === w[3]) return true;
  }
  return false;
}

/** Track facts from a trak box. */
export function trackInfo(b, trak) {
  const tkhd = child(b, trak, 'tkhd');
  const mdia = child(b, trak, 'mdia');
  const mdhd = mdia && child(b, mdia, 'mdhd');
  const hdlr = mdia && child(b, mdia, 'hdlr');
  if (!tkhd || !mdhd || !hdlr) throw new MuxError('BAD_TRACK', 'Track MP4 thiếu thông tin.');
  const tv = b[tkhd.start + 8];
  const mv = b[mdhd.start + 8];
  return {
    trak,
    id: u32(b, tkhd.start + 12 + (tv === 1 ? 16 : 8)),
    timescale: u32(b, mdhd.start + 12 + (mv === 1 ? 16 : 8)),
    handler: fourcc(b, hdlr.start + 16),
  };
}

export function movieTimescale(b, moov) {
  const mvhd = child(b, moov, 'mvhd');
  if (!mvhd) throw new MuxError('BAD_MOOV', 'Thiếu mvhd.');
  return { mvhd, timescale: u32(b, mvhd.start + 12 + (b[mvhd.start + 8] === 1 ? 16 : 8)) };
}

export function trexFor(b, mvex, id) {
  return children(b, mvex).find((x) => x.type === 'trex' && u32(b, x.start + 12) === id) || null;
}

/**
 * Facts of one moof: byte positions to patch and, per traf, track ID, decode time and duration
 * (in the track's timescale). defDur(trackId) gives the trex default sample duration.
 */
export function moofInfo(b, moof, defDur = () => 0) {
  const info = { mfhd: -1, tfhds: [], baseOffsets: [], trafs: [] };
  const mfhd = child(b, moof, 'mfhd');
  if (mfhd) info.mfhd = mfhd.start + 12;
  for (const traf of children(b, moof)) {
    if (traf.type !== 'traf') continue;
    const tfhd = child(b, traf, 'tfhd');
    if (!tfhd) continue;
    const flags = u32(b, tfhd.start + 8) & 0xffffff;
    const id = u32(b, tfhd.start + 12);
    info.tfhds.push(tfhd.start + 12);
    let p = tfhd.start + 16;
    if (flags & 0x1) {
      info.baseOffsets.push(p);
      p += 8;
    }
    if (flags & 0x2) p += 4;
    const def = flags & 0x8 ? u32(b, p) : defDur(id);
    const tfdt = child(b, traf, 'tfdt');
    const time = tfdt ? (b[tfdt.start + 8] === 1 ? u64(b, tfdt.start + 12) : u32(b, tfdt.start + 12)) : null;
    let dur = 0;
    for (const tr of children(b, traf)) {
      if (tr.type !== 'trun') continue;
      const tf = u32(b, tr.start + 8) & 0xffffff;
      const n = u32(b, tr.start + 12);
      let q = tr.start + 16 + (tf & 0x1 ? 4 : 0) + (tf & 0x4 ? 4 : 0);
      if (tf & 0x100) {
        const stride = 4 * ((tf & 0x100 ? 1 : 0) + (tf & 0x200 ? 1 : 0) + (tf & 0x400 ? 1 : 0) + (tf & 0x800 ? 1 : 0));
        for (let k = 0; k < n && q + 4 <= tr.end; k++, q += stride) dur += u32(b, q);
      } else {
        dur += n * def;
      }
    }
    info.trafs.push({ id, time, dur });
  }
  return info;
}

/** moof+mdat pairs of one single-track file, with times in the track's timescale. */
function fragments(b, top, defaultDuration) {
  const out = [];
  let running = 0;
  for (let i = 0; i < top.length; i++) {
    const moof = top[i];
    if (moof.type !== 'moof') continue;
    let j = i + 1;
    while (j < top.length && top[j].type !== 'mdat' && top[j].type !== 'moof') j++;
    if (j >= top.length || top[j].type !== 'mdat' || top[j].truncated) continue;
    const mdat = top[j];
    const mi = moofInfo(b, moof, () => defaultDuration);
    if (!mi.trafs.length) continue;
    const frag = { start: moof.start, moofEnd: moof.end, end: mdat.end, tfhds: mi.tfhds, baseOffsets: mi.baseOffsets, mfhd: mi.mfhd, time: null, dur: 0 };
    for (const t of mi.trafs) {
      if (t.time != null && frag.time == null) frag.time = t.time;
      frag.dur = Math.max(frag.dur, t.dur);
    }
    if (frag.time == null) frag.time = running;
    running = frag.time + frag.dur;
    out.push(frag);
    i = j;
  }
  return out;
}

export function ftyp(origB, origFtyp) {
  const brands = new Set(['isom', 'iso6', 'mp41']);
  if (origFtyp) for (let o = origFtyp.start + 16; o + 4 <= origFtyp.end; o += 4) brands.add(fourcc(origB, o));
  brands.delete('dash');
  const body = new Uint8Array(8 + brands.size * 4);
  body.set([105, 115, 111, 109], 0); // major brand "isom"
  w32(body, 4, 0x200);
  let o = 8;
  for (const br of brands) {
    for (let i = 0; i < 4; i++) body[o + i] = br.charCodeAt(i) & 255;
    o += 4;
  }
  return box('ftyp', body);
}

/** Copies a trak, setting its track ID and moving its durations to a new movie timescale. */
export function copyTrak(b, trak, newId, fromScale, toScale, durationSec) {
  const t = b.slice(trak.start, trak.end);
  const root = boxes(t)[0];
  const scale = (v) => (fromScale && toScale && fromScale !== toScale ? Math.round((v * toScale) / fromScale) : v);
  const tkhd = child(t, root, 'tkhd');
  const v = t[tkhd.start + 8];
  w32(t, tkhd.start + 12 + (v === 1 ? 16 : 8), newId);
  const durPos = tkhd.start + 12 + (v === 1 ? 16 : 8) + 8;
  const cur = v === 1 ? u64(t, durPos) : u32(t, durPos);
  const next = cur && cur !== 0xffffffff ? scale(cur) : Math.round(durationSec * toScale);
  if (v === 1) w64(t, durPos, next);
  else w32(t, durPos, Math.min(next, 0xfffffffe));
  const edts = child(t, root, 'edts');
  const elst = edts && child(t, edts, 'elst');
  if (elst && fromScale !== toScale) {
    const ev = t[elst.start + 8];
    const n = u32(t, elst.start + 12);
    const stride = ev === 1 ? 20 : 12;
    for (let k = 0, o = elst.start + 16; k < n && o + stride <= elst.end; k++, o += stride) {
      if (ev === 1) w64(t, o, scale(u64(t, o)));
      else w32(t, o, Math.min(scale(u32(t, o)), 0xffffffff));
    }
  }
  return t;
}

export function trex(b, found, id) {
  if (found) {
    const t = b.slice(found.start, found.end);
    w32(t, 12, id);
    return t;
  }
  const body = new Uint8Array(24);
  w32(body, 4, id);
  w32(body, 8, 1); // default_sample_description_index
  return box('trex', body);
}

/**
 * ftyp + moov for one video and one audio track taken from two single-track files.
 * v/a: {b: bytes, top (v only), moov, mvex, track: trackInfo()}; durations in seconds.
 * @returns {{head: Uint8Array, moov: Uint8Array, audioId: number}}
 */
export function muxHeader(v, a, vSec, aSec) {
  const vt = v.track;
  const at = a.track;
  const audioId = vt.id === 0xffffffff ? 1 : vt.id + 1;
  const { mvhd, timescale: movieScale } = movieTimescale(v.b, v.moov);
  const { timescale: audioMovieScale } = movieTimescale(a.b, a.moov);
  const movieDur = Math.round(Math.max(vSec, aSec) * movieScale);
  // moov: mvhd + video trak + audio trak + mvex(mehd, trex, trex)
  const mv = v.b.slice(mvhd.start, mvhd.end);
  if (mv[8] === 1) w64(mv, 12 + 16 + 4, movieDur);
  else w32(mv, 12 + 8 + 4, Math.min(movieDur, 0xfffffffe));
  w32(mv, mv.length - 4, Math.max(vt.id, audioId) + 1);
  const vTrak = copyTrak(v.b, vt.trak, vt.id, movieScale, movieScale, vSec);
  const aTrak = copyTrak(a.b, at.trak, audioId, audioMovieScale, movieScale, aSec);
  const mehdBody = new Uint8Array(12);
  mehdBody[0] = 1; // version 1: 64-bit fragment_duration
  w64(mehdBody, 4, movieDur);
  const mvex = box('mvex', box('mehd', mehdBody), trex(v.b, trexFor(v.b, v.mvex, vt.id), vt.id), trex(a.b, trexFor(a.b, a.mvex, at.id), audioId));
  const moov = box('moov', mv, vTrak, aTrak, mvex);
  const head = ftyp(v.b, (v.top || boxes(v.b)).find((x) => x.type === 'ftyp'));
  return { head, moov, audioId };
}

/**
 * @param {ArrayBuffer|Uint8Array} videoBuf video-only fragmented MP4
 * @param {ArrayBuffer|Uint8Array} audioBuf audio-only fragmented MP4
 * @returns {{parts: Uint8Array[], size: number, duration: number}}
 */
export function muxFmp4(videoBuf, audioBuf) {
  const V = videoBuf instanceof Uint8Array ? videoBuf : new Uint8Array(videoBuf);
  const A = audioBuf instanceof Uint8Array ? audioBuf : new Uint8Array(audioBuf);
  const vTop = boxes(V);
  const aTop = boxes(A);
  const vMoov = vTop.find((x) => x.type === 'moov');
  const aMoov = aTop.find((x) => x.type === 'moov');
  if (!vMoov || !aMoov) throw new MuxError('NO_MOOV', 'Không phải file MP4 hợp lệ.');
  if (hasEncryption(V, vMoov) || hasEncryption(A, aMoov)) throw new MuxError('DRM', 'Nội dung có DRM – PMT không ghép.');
  const vMvex = child(V, vMoov, 'mvex');
  const aMvex = child(A, aMoov, 'mvex');
  if (!vMvex || !aMvex) throw new MuxError('NOT_FRAGMENTED', 'File không phải MP4 phân mảnh: cần ffmpeg (helper) để ghép.');
  const vTraks = children(V, vMoov).filter((x) => x.type === 'trak');
  const aTraks = children(A, aMoov).filter((x) => x.type === 'trak');
  if (vTraks.length !== 1 || aTraks.length !== 1) throw new MuxError('MULTI_TRACK', 'Mỗi file phải có đúng 1 track.');
  const vt = trackInfo(V, vTraks[0]);
  const at = trackInfo(A, aTraks[0]);
  if (vt.handler !== 'vide') throw new MuxError('NOT_VIDEO', 'File video không chứa track hình.');
  if (at.handler !== 'soun') throw new MuxError('NOT_AUDIO', 'File audio không chứa track tiếng.');

  const vTrex = trexFor(V, vMvex, vt.id);
  const aTrex = trexFor(A, aMvex, at.id);
  const vFrags = fragments(V, vTop, vTrex ? u32(V, vTrex.start + 20) : 0);
  const aFrags = fragments(A, aTop, aTrex ? u32(A, aTrex.start + 20) : 0);
  if (!vFrags.length || !aFrags.length) throw new MuxError('NO_FRAGMENTS', 'Không tìm thấy dữ liệu (moof/mdat).');

  const endSec = (frags, scale) => frags.reduce((m, f) => Math.max(m, (f.time + f.dur) / (scale || 1)), 0);
  const vSec = endSec(vFrags, vt.timescale);
  const aSec = endSec(aFrags, at.timescale);
  const duration = Math.max(vSec, aSec);
  const { head, moov, audioId } = muxHeader({ b: V, top: vTop, moov: vMoov, mvex: vMvex, track: vt }, { b: A, moov: aMoov, mvex: aMvex, track: at }, vSec, aSec);

  // ---- fragments, interleaved by time (video first on ties)
  const list = [
    ...vFrags.map((f, i) => ({ f, src: V, audio: false, t: f.time / (vt.timescale || 1), i })),
    ...aFrags.map((f, i) => ({ f, src: A, audio: true, t: f.time / (at.timescale || 1), i })),
  ].sort((x, y) => x.t - y.t || (x.audio === y.audio ? x.i - y.i : x.audio ? 1 : -1));

  const parts = [head, moov];
  let pos = head.length + moov.length;
  let seq = 0;
  for (const { f, src, audio } of list) {
    const moof = src.slice(f.start, f.moofEnd);
    if (f.mfhd >= 0) w32(moof, f.mfhd - f.start, ++seq);
    if (audio) for (const p of f.tfhds) w32(moof, p - f.start, audioId);
    for (const p of f.baseOffsets) {
      const old = u64(src, p);
      w64(moof, p - f.start, old + (pos - f.start)); // absolute offsets move with the fragment
    }
    parts.push(moof);
    if (f.end > f.moofEnd) parts.push(src.subarray(f.moofEnd, f.end));
    pos += f.end - f.start;
  }
  return { parts, size: pos, duration };
}
