// Talks to helper/host.js over the Native Messaging framing, like Chrome does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import { execFileSync } from 'node:child_process';

const host = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'helper', 'host.js');

function startHost(env = process.env) {
  const child = spawn(process.execPath, [host, 'chrome-extension://test/'], { stdio: ['pipe', 'pipe', 'ignore'], env });
  let buf = Buffer.alloc(0);
  const waiters = [];
  child.stdout.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 4) {
      const len = buf.readUInt32LE(0);
      if (buf.length < 4 + len) break;
      const msg = JSON.parse(buf.subarray(4, 4 + len).toString('utf8'));
      buf = buf.subarray(4 + len);
      if (msg.type === 'result') waiters.shift()?.(msg);
    }
  });
  const request = (obj) =>
    new Promise((resolve) => {
      waiters.push(resolve);
      const body = Buffer.from(JSON.stringify(obj), 'utf8');
      const head = Buffer.alloc(4);
      head.writeUInt32LE(body.length);
      child.stdin.write(Buffer.concat([head, body]));
    });
  return { child, request };
}

test('helper answers ping with versions and output dir', async () => {
  const { child, request } = startHost();
  const r = await request({ id: 7, cmd: 'ping' });
  assert.equal(r.type, 'result');
  assert.equal(r.id, 7);
  assert.equal(r.ok, true);
  assert.equal(r.data.version, '0.3.0');
  // The user's Downloads folder itself, no "PMT" subfolder.
  assert.ok(path.isAbsolute(r.data.defaultOutDir) && fs.existsSync(r.data.defaultOutDir), r.data.defaultOutDir);
  assert.doesNotMatch(r.data.defaultOutDir, /[\\/]PMT$/i);
  child.stdin.end();
  await new Promise((res) => child.on('close', res));
});

test('helper rejects non-http URLs and unknown commands', async () => {
  const { child, request } = startHost();
  const a = await request({ id: 1, cmd: 'download', jobId: 'x', url: 'file:///C:/Windows/win.ini' });
  assert.equal(a.ok, false);
  assert.match(a.error, /http/);
  const b = await request({ id: 2, cmd: 'merge', jobId: 'y', video: 'C:\\Windows\\win.ini', audio: 'C:\\Windows\\win.ini' });
  assert.equal(b.ok, false);
  const m = await request({ id: 4, cmd: 'mux', jobId: 'z', video: 'file:///C:/Windows/win.ini', audio: 'https://a.test/a.m4a' });
  assert.equal(m.ok, false);
  const c = await request({ id: 3, cmd: 'rm -rf' });
  assert.equal(c.ok, false);
  assert.match(c.error, /không hỗ trợ/);
  child.stdin.end();
  await new Promise((res) => child.on('close', res));
});

test('helper check-dir and move: save location commands', async () => {
  const { child, request } = startHost();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pmt-move-'));
  try {
    const dl = path.join(tmp, 'Downloads', 'PMT', 'site.test');
    fs.mkdirSync(dl, { recursive: true });
    const target = path.join(tmp, 'Đích lưu');

    // check-dir creates the folder and proves it is writable; relative paths are refused.
    const ok = await request({ id: 1, cmd: 'check-dir', dir: target });
    assert.equal(ok.ok, true, ok.error);
    assert.equal(ok.data.path, target);
    assert.ok(fs.statSync(target).isDirectory());
    assert.deepEqual(fs.readdirSync(target), [], 'write probe removed');
    const rel = await request({ id: 2, cmd: 'check-dir', dir: 'relative\\dir' });
    assert.equal(rel.ok, false);

    // move keeps the site sub-folder and never overwrites.
    const a = path.join(dl, 'clip.mp4');
    fs.writeFileSync(a, 'one');
    const m1 = await request({ id: 3, cmd: 'move', src: a, dir: target, sub: 'site.test' });
    assert.equal(m1.ok, true, m1.error);
    assert.equal(m1.data.path, path.join(target, 'site.test', 'clip.mp4'));
    assert.equal(fs.readFileSync(m1.data.path, 'utf8'), 'one');
    assert.equal(fs.existsSync(a), false);
    fs.writeFileSync(a, 'two');
    const m2 = await request({ id: 4, cmd: 'move', src: a, dir: target, sub: 'site.test' });
    assert.equal(m2.data.path, path.join(target, 'site.test', 'clip (2).mp4'));
    assert.equal(fs.readFileSync(m1.data.path, 'utf8'), 'one');

    // The browser's " (1)" (from an unrelated file in Downloads) is dropped: "name" wins.
    const b = path.join(dl, 'clip (1).mp4');
    fs.writeFileSync(b, 'renamed');
    const mb = await request({ id: 8, cmd: 'move', src: b, dir: target, sub: 'other', name: 'clip.mp4' });
    assert.equal(mb.data.path, path.join(target, 'other', 'clip.mp4'));

    // "../" in the sub-folder cannot climb out of the chosen folder.
    fs.writeFileSync(a, 'three');
    const m3 = await request({ id: 5, cmd: 'move', src: a, dir: target, sub: '../../evil' });
    assert.equal(m3.ok, true, m3.error);
    assert.ok(m3.data.path.startsWith(target + path.sep), m3.data.path);

    // Same folder as the browser's: the file stays as it is.
    fs.writeFileSync(a, 'four');
    const m4 = await request({ id: 6, cmd: 'move', src: a, dir: path.join(tmp, 'Downloads', 'PMT'), sub: 'site.test' });
    assert.equal(m4.data.path, a);
    assert.equal(fs.readFileSync(a, 'utf8'), 'four');

    const bad = await request({ id: 7, cmd: 'move', src: path.join(tmp, 'missing.mp4'), dir: target });
    assert.equal(bad.ok, false);
  } finally {
    child.stdin.end();
    await new Promise((res) => child.on('close', res));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// End-to-end "mux" with a real ffmpeg (helper/bin, PATH or PMT_FFMPEG_DIR).
function ffmpegDir() {
  const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const dirs = [process.env.PMT_FFMPEG_DIR, path.join(path.dirname(host), 'bin'), ...(process.env.PATH || '').split(path.delimiter)];
  return dirs.find((d) => d && fs.existsSync(path.join(d, exe))) || null;
}
const ffdir = ffmpegDir();

test('helper mux: joins video + audio URLs into one MP4, sending the Referer', { skip: !ffdir && 'ffmpeg not found' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmt-hmux-'));
  const ff = path.join(ffdir, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  execFileSync(ff, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=25', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-f', 'mp4', '-movflags', '+dash', path.join(dir, 'v.mp4')]);
  execFileSync(ff, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '2', '-c:a', 'aac', '-f', 'mp4', '-movflags', '+dash', path.join(dir, 'a.mp4')]);
  const referers = [];
  const server = http.createServer((req, res) => {
    referers.push(req.headers.referer || '');
    if (req.headers.referer !== 'https://www.facebook.com/stories/1/') {
      res.writeHead(403).end();
      return;
    }
    const file = path.join(dir, req.url.includes('audio') ? 'a.mp4' : 'v.mp4');
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': fs.statSync(file).size });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const { child, request } = startHost({ ...process.env, PATH: `${ffdir}${path.delimiter}${process.env.PATH}` });
  try {
    const done = new Promise((resolve) => {
      let buf = Buffer.alloc(0);
      child.stdout.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        while (buf.length >= 4) {
          const len = buf.readUInt32LE(0);
          if (buf.length < 4 + len) break;
          const msg = JSON.parse(buf.subarray(4, 4 + len).toString('utf8'));
          buf = buf.subarray(4 + len);
          if (msg.type === 'job' && msg.status !== 'running') resolve(msg);
        }
      });
    });
    const r = await request({ id: 9, cmd: 'mux', jobId: 'mux1', video: `${base}/video.mp4`, audio: `${base}/audio.mp4`, referer: 'https://www.facebook.com/stories/1/', userAgent: 'PMT-test', title: 'Lan - story', outDir: dir });
    assert.equal(r.ok, true, r.error);
    const end = await done;
    assert.equal(end.status, 'done', end.error);
    assert.equal(path.basename(end.file), 'Lan - story.mp4');
    const probe = execFileSync(path.join(ffdir, process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe'), ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', end.file]).toString();
    assert.deepEqual(probe.trim().split(/\r?\n/).sort(), ['audio', 'video']);
    assert.ok(referers.length >= 2, `requests: ${referers.length}`);
    assert.ok(referers.every((x) => x === 'https://www.facebook.com/stories/1/'), JSON.stringify(referers));
  } finally {
    child.stdin.end();
    await new Promise((res) => (child.exitCode !== null ? res() : child.on('close', res)));
    server.closeAllConnections?.();
    server.close();
  }
  fs.rmSync(dir, { recursive: true, force: true });
});
