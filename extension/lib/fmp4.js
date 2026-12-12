// Builds one playable MP4 from what a page appended to its MediaSource buffers.
// Input is Blobs (any size: only box headers and moof boxes are read into memory; media
// data stays in the Blobs and is referenced by slices). Fragments are put in time order,
// duplicates (the same fragment appended twice) are dropped, and a separate video and audio
// track are joined into one file. Used by the receiver frame; pure, so Node can test it.
import { MuxError, boxes, children, child, trackInfo, trexFor, moofInfo, muxHeader, hasEncryption, u32, u64, w32, w64, fourcc } from './mp4mux.js';

const bytesOf = async (blob, start, end) => new Uint8Array(await blob.slice(start, end).arrayBuffer());

/** Facts of an init segment (ftyp + moov). */
export function readInit(init) {
  const b = init instanceof Uint8Array ? init : new Uint8Array(init);
  const top = boxes(b);
  const moov = top.find((x) => x.type === 'moov');
  if (!moov) throw new MuxError('NO_MOOV', 'Thiếu phần khởi tạo (moov).');
  if (hasEncryption(b, moov)) throw new MuxError('DRM', 'Nội dung có DRM – PMT không lưu.');
  const mvex = child(b, moov, 'mvex') || null;
  const tracks = children(b, moov)
    .filter((x) => x.type === 'trak')
    .map((trak) => {
      const t = trackInfo(b, trak);
      const tx = mvex && trexFor(b, mvex, t.id);
      return { ...t, defDur: tx ? u32(b, tx.start + 20) : 0 };
    });
  if (!tracks.length) throw new MuxError('NO_TRACK', 'Không có track nào.');
  const handlers = new Set(tracks.map((t) => t.handler));
  return { b, top, moov, mvex, tracks, kind: handlers.has('vide') && handlers.has('soun') ? 'av' : handlers.has('vide') ? 'video' : handlers.has('soun') ? 'audio' : 'other' };
}

/**
 * Lists the moof+mdat fragments in a Blob of appended media data.
 * Each: {start, moofEnd, end, moof (bytes), info (moofInfo), sec, endSec, key}.
 */
export async function indexFragments(blob, init) {
  const byId = new Map(init.tracks.map((t) => [t.id, t]));
  const defDur = (id) => byId.get(id)?.defDur || init.tracks[0].defDur || 0;
  const out = [];
  let pending = null; // moof waiting for its mdat
  let p = 0;
  const size = blob.size;
  while (p + 8 <= size) {
    const h = await bytesOf(blob, p, Math.min(p + 16, size));
    let len = u32(h, 0);
    const type = fourcc(h, 4);
    let hdr = 8;
    if (len === 1) {
      if (h.length < 16) break;
      len = u64(h, 8);
      hdr = 16;
    } else if (len === 0) {
      len = size - p;
    }
    if (len < hdr || p + len > size) break; // cut short: the rest was never appended
    if (type === 'moof') {
      const moof = await bytesOf(blob, p, p + len);
      const info = moofInfo(moof, { type, start: 0, end: len, hdr }, defDur);
      pending = info.trafs.length ? { start: p, moofEnd: p + len, moof, info } : null;
    } else if (type === 'mdat' && pending) {
      const f = { ...pending, end: p + len };
      let sec = Infinity;
      let endSec = 0;
      const key = [];
      for (const t of f.info.trafs) {
        const scale = byId.get(t.id)?.timescale || 1;
        if (t.time == null) continue;
        sec = Math.min(sec, t.time / scale);
        endSec = Math.max(endSec, (t.time + t.dur) / scale);
        key.push(`${t.id}:${t.time}`);
      }
      if (key.length) out.push({ ...f, sec, endSec, key: key.join(',') });
      pending = null;
    }
    p += len;
  }
  return out;
}

/** Time order, each fragment once (a later copy wins: it is the one the player kept). */
export function orderFragments(frags) {
  const last = new Map();
  frags.forEach((f, i) => last.set(f.key, i));
  return frags
    .map((f, i) => ({ f, i }))
    .filter(({ f, i }) => last.get(f.key) === i)
    .sort((x, y) => x.f.sec - y.f.sec || x.i - y.i)
    .map(({ f }) => f);
}

/** Seconds covered by ordered fragments (overlaps counted once). */
export function coveredSeconds(frags) {
  let total = 0;
  let end = -Infinity;
  for (const f of frags) {
    const s = Math.max(f.sec, end);
    if (f.endSec > s) total += f.endSec - s;
    end = Math.max(end, f.endSec);
  }
  return total;
}

/** Gaps longer than minGap seconds between ordered fragments: [[from, to], ...]. */
export function gaps(frags, minGap = 0.5) {
  const out = [];
  let end = frags[0]?.sec ?? 0;
  for (const f of frags) {
    if (f.sec - end > minGap) out.push([end, f.sec]);
    end = Math.max(end, f.endSec);
  }
  return out;
}

/** Picks the generation (init + data) of one track that covers the most time. */
export async function bestGeneration(gens) {
  let best = null;
  for (const g of gens) {
    if (!g?.init || !g.data?.size) continue;
    const init = readInit(g.init);
    const frags = orderFragments(await indexFragments(g.data, init));
    if (!frags.length) continue;
    const cov = coveredSeconds(frags);
    if (!best || cov > best.cov) best = { init, data: g.data, frags, cov };
  }
  return best;
}

/** Copies a fragment's moof with new sequence number, track IDs and absolute offsets. */
function patchMoof(f, seq, pos, trackMap) {
  const moof = f.moof.slice();
  if (f.info.mfhd >= 0) w32(moof, f.info.mfhd, seq);
  if (trackMap) for (const p of f.info.tfhds) w32(moof, p, trackMap(u32(moof, p)));
  for (const p of f.info.baseOffsets) w64(moof, p, u64(moof, p) + (pos - f.start)); // offsets move with the fragment
  return moof;
}

/**
 * One MP4 from the tracks a page fed to MediaSource.
 * @param {{kind: string, gens: {init: Uint8Array, data: Blob}[]}[]} tracks fMP4 tracks only
 * @returns {Promise<{parts: (Uint8Array|Blob)[], size: number, duration: number, start: number, covered: number, gaps: number[][], ext: string}>}
 */
export async function assembleMp4(tracks) {
  const picked = [];
  for (const t of tracks) {
    const g = await bestGeneration(t.gens || []);
    if (g) picked.push(g);
  }
  if (!picked.length) throw new MuxError('NO_FRAGMENTS', 'Không có dữ liệu video nào.');
  const video = picked.find((g) => g.init.kind === 'av') || picked.find((g) => g.init.kind === 'video');
  const audio = video?.init.kind === 'av' ? null : picked.find((g) => g.init.kind === 'audio');
  const span = (g) => ({ start: g.frags[0].sec, end: g.frags.reduce((m, f) => Math.max(m, f.endSec), 0) });

  const parts = [];
  let pos = 0;
  let seq = 0;
  const push = (p) => {
    parts.push(p);
    pos += p.size ?? p.length;
  };
  const pushFrag = (g, f, trackMap) => {
    push(patchMoof(f, ++seq, pos, trackMap));
    if (f.end > f.moofEnd) push(g.data.slice(f.moofEnd, f.end));
  };

  if (video && audio) {
    const vt = video.init.tracks.find((t) => t.handler === 'vide');
    const at = audio.init.tracks.find((t) => t.handler === 'soun');
    if (video.init.tracks.length !== 1 || audio.init.tracks.length !== 1 || !video.init.mvex || !audio.init.mvex) throw new MuxError('MULTI_TRACK', 'Không ghép được hai track này.');
    const vs = span(video);
    const as = span(audio);
    const { head, moov, audioId } = muxHeader({ b: video.init.b, top: video.init.top, moov: video.init.moov, mvex: video.init.mvex, track: vt }, { b: audio.init.b, moov: audio.init.moov, mvex: audio.init.mvex, track: at }, vs.end, as.end);
    push(head);
    push(moov);
    const list = [...video.frags.map((f) => ({ g: video, f, a: false })), ...audio.frags.map((f) => ({ g: audio, f, a: true }))].sort((x, y) => x.f.sec - y.f.sec || (x.a === y.a ? 0 : x.a ? 1 : -1));
    for (const { g, f, a } of list) pushFrag(g, f, a ? () => audioId : null);
    const covered = Math.min(coveredSeconds(video.frags), coveredSeconds(audio.frags));
    return { parts, size: pos, duration: Math.max(vs.end, as.end), start: Math.min(vs.start, as.start), covered, gaps: gaps(video.frags), ext: 'mp4' };
  }

  const one = video || picked[0];
  push(one.init.b);
  for (const f of one.frags) pushFrag(one, f, null);
  const s = span(one);
  return { parts, size: pos, duration: s.end, start: s.start, covered: one.cov, gaps: gaps(one.frags), ext: one.init.kind === 'audio' ? 'm4a' : 'mp4' };
}
