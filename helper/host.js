#!/usr/bin/env node
// PMT helper – Native Messaging host (com.pmt.helper).
// Chrome/Edge start this process when the extension connects. Messages are
// 4-byte little-endian length + UTF-8 JSON on stdin/stdout. Never print anything
// else to stdout: logs go to stderr and helper/host.log.
//
// Commands: ping | info | download | merge | mux | cancel | reveal | pick-folder | check-dir | move
// Uses yt-dlp (downloads, format selection, HLS/DASH, AES-128 HLS) and ffmpeg (merging).

import { spawn, execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const VERSION = '0.3.0';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.join(HERE, 'bin');
const LOG = path.join(HERE, 'host.log');
const IS_WIN = process.platform === 'win32';
const MAX_MSG = 1000 * 1000; // Chrome limit host -> browser is 1 MB
const MSE_NAME = /^pmt-mse-[a-z0-9]+-(video|audio|track)\d*( \(\d+\))?\.(mp4|m4a|webm|weba)$/i;

// ------------------------------------------------------------------ logging
function log(...args) {
  const line = `[${new Date().toISOString()}] ${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}\n`;
  process.stderr.write(line);
  try {
    if (fs.existsSync(LOG) && fs.statSync(LOG).size > 1024 * 1024) fs.renameSync(LOG, `${LOG}.old`);
    fs.appendFileSync(LOG, line);
  } catch {}
}
process.on('uncaughtException', (e) => log('uncaught', e?.stack || String(e)));
process.on('unhandledRejection', (e) => log('unhandled', e?.stack || String(e)));

// ------------------------------------------------------------------ framing
function send(obj) {
  let body = Buffer.from(JSON.stringify(obj), 'utf8');
  if (body.length > MAX_MSG) {
    body = Buffer.from(JSON.stringify({ type: obj.type, id: obj.id, jobId: obj.jobId, ok: false, error: 'Phản hồi quá lớn' }), 'utf8');
  }
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  process.stdout.write(Buffer.concat([head, body]));
}

let inBuf = Buffer.alloc(0);
let stdinClosed = false;
process.stdin.on('data', (chunk) => {
  inBuf = Buffer.concat([inBuf, chunk]);
  while (inBuf.length >= 4) {
    const len = inBuf.readUInt32LE(0);
    if (inBuf.length < 4 + len) break;
    const raw = inBuf.subarray(4, 4 + len).toString('utf8');
    inBuf = inBuf.subarray(4 + len);
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      log('bad json');
      continue;
    }
    handle(msg);
  }
});
process.stdin.on('end', () => {
  stdinClosed = true;
  maybeExit();
});

function maybeExit() {
  if (stdinClosed && jobs.size === 0) process.exit(0);
}

// ------------------------------------------------------------------ tools
const exe = (n) => (IS_WIN ? `${n}.exe` : n);
function findTool(name) {
  const local = path.join(BIN, exe(name));
  if (fs.existsSync(local)) return local;
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    const p = path.join(dir, exe(name));
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function firstLine(bin, args) {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: 20000, windowsHide: true }, (err, out) => resolve(err ? null : String(out).split(/\r?\n/)[0].trim()));
  });
}

let toolsCache = null;
async function tools() {
  if (toolsCache) return toolsCache;
  const ytdlpPath = findTool('yt-dlp');
  const ffmpegPath = findTool('ffmpeg');
  const ytdlp = ytdlpPath ? await firstLine(ytdlpPath, ['--version']) : null;
  const ffLine = ffmpegPath ? await firstLine(ffmpegPath, ['-hide_banner', '-version']) : null;
  const ffmpeg = ffLine ? ffLine.match(/version\s+(\S+)/)?.[1] || ffLine : null;
  toolsCache = { ytdlpPath, ffmpegPath, ytdlp, ffmpeg };
  return toolsCache;
}

const childEnv = () => ({ ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' });

// ------------------------------------------------------------------ helpers
let downloadsCache = '';
/**
 * The user's Downloads folder (Windows: the "Downloads" known folder, which may have been
 * moved to another drive), not the browser's download setting. Files go straight into it.
 */
function defaultOutDir() {
  if (downloadsCache) return downloadsCache;
  let dir = '';
  if (IS_WIN) {
    try {
      const out = execFileSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders', '/v', '{374DE290-123F-4565-9164-39C4925E467B}'], { encoding: 'utf8', windowsHide: true, timeout: 3000 });
      const m = /REG_(?:EXPAND_)?SZ\s+(.+)/.exec(out);
      if (m) dir = m[1].trim().replace(/%([^%]+)%/g, (all, k) => process.env[k] ?? all);
    } catch {}
  }
  // reg prints in the console code page: a path it garbled does not exist.
  if (!dir || !path.isAbsolute(dir) || !fs.existsSync(dir)) dir = path.join(os.homedir(), 'Downloads');
  downloadsCache = dir;
  return dir;
}

function resolveOutDir(dir) {
  const d = dir && path.isAbsolute(dir) ? dir : defaultOutDir();
  fs.mkdirSync(d, { recursive: true });
  return d;
}

function sanitize(name, max = 120) {
  let s = String(name || '')
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');
  s = Array.from(s).slice(0, max).join('').trim();
  return s || 'video';
}

function uniquePath(p) {
  if (!fs.existsSync(p)) return p;
  const { dir, name, ext } = path.parse(p);
  for (let i = 2; i < 1000; i++) {
    const c = path.join(dir, `${name} (${i})${ext}`);
    if (!fs.existsSync(c)) return c;
  }
  return path.join(dir, `${name} ${Date.now()}${ext}`);
}

function writeCookies(text) {
  if (!text) return null;
  const file = path.join(os.tmpdir(), `pmt-cookies-${crypto.randomBytes(8).toString('hex')}.txt`);
  fs.writeFileSync(file, text, { mode: 0o600 });
  return file;
}

function rmQuiet(file) {
  if (!file) return;
  try {
    fs.unlinkSync(file);
  } catch {}
}

function assertHttpUrl(url) {
  if (!/^https?:\/\//i.test(String(url || ''))) throw new Error('Chỉ hỗ trợ URL http/https.');
}

const isYouTube = (url) => /^https?:\/\/([\w-]+\.)*(youtube\.com|youtube-nocookie\.com|youtu\.be)\//i.test(String(url || ''));
// yt-dlp needs a JavaScript runtime to solve YouTube's challenges (without one, formats go
// missing). The helper runs in Node.js already: yt-dlp uses this same node (EJS needs 20+).
const NODE_JS = Number(process.versions.node.split('.')[0]) >= 20 ? process.execPath : '';

function ytdlpCommon(msg, cookieFile, t) {
  const a = ['--no-colors', '--encoding', 'utf-8', '--no-warnings'];
  if (NODE_JS) a.push('--js-runtimes', `node:${NODE_JS}`);
  // YouTube's clients bring their own User-Agent; the browser's can make the files refuse.
  if (msg.userAgent && !isYouTube(msg.url)) a.push('--user-agent', String(msg.userAgent));
  if (msg.referer && /^https?:/i.test(msg.referer)) a.push('--referer', String(msg.referer));
  if (cookieFile) a.push('--cookies', cookieFile);
  if (t.ffmpegPath) a.push('--ffmpeg-location', path.dirname(t.ffmpegPath));
  return a;
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (IS_WIN) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
  else child.kill('SIGTERM');
}

function lines(stream, onLine) {
  let rest = '';
  stream.setEncoding('utf8');
  stream.on('data', (d) => {
    rest += d;
    const parts = rest.split(/\r?\n|\r/);
    rest = parts.pop();
    for (const l of parts) if (l.trim()) onLine(l);
  });
  stream.on('end', () => rest.trim() && onLine(rest));
}

// ------------------------------------------------------------------ jobs
const jobs = new Map(); // jobId -> { child, canceled }

function jobEvent(jobId, data) {
  send({ type: 'job', jobId, ...data });
}

async function cmdInfo(msg) {
  assertHttpUrl(msg.url);
  const t = await tools();
  if (!t.ytdlpPath) throw new Error('Không tìm thấy yt-dlp.');
  const cookieFile = writeCookies(msg.cookies);
  try {
    const args = [...ytdlpCommon(msg, cookieFile, t), '-J', '--no-playlist', '--', msg.url];
    const out = await new Promise((resolve, reject) => {
      const child = spawn(t.ytdlpPath, args, { windowsHide: true, env: childEnv() });
      const chunks = [];
      let err = '';
      child.stdout.on('data', (d) => chunks.push(d));
      child.stderr.on('data', (d) => (err += d.toString('utf8')));
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) resolve(Buffer.concat(chunks).toString('utf8'));
        else reject(new Error(lastError(err) || `yt-dlp thoát với mã ${code}`));
      });
    });
    let info = JSON.parse(out);
    if (info._type === 'playlist' && Array.isArray(info.entries) && info.entries.length) info = info.entries[0];
    return {
      id: info.id || '',
      title: info.title || '',
      channel: info.channel || info.uploader || '',
      duration: info.duration || 0,
      extractor: info.extractor_key || info.extractor || '',
      isLive: !!info.is_live,
      thumbnail: info.thumbnail || '',
      formats: (info.formats || []).slice(-200).map((f) => ({
        id: f.format_id,
        ext: f.ext,
        height: f.height || 0,
        width: f.width || 0,
        fps: f.fps || 0,
        vcodec: f.vcodec || '',
        acodec: f.acodec || '',
        filesize: f.filesize || f.filesize_approx || 0,
        tbr: f.tbr || 0,
        abr: f.abr || 0,
        protocol: f.protocol || '',
        dynamicRange: f.dynamic_range || '',
        note: f.format_note || '',
      })),
    };
  } finally {
    rmQuiet(cookieFile);
  }
}

function lastError(text) {
  const ls = String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const e = [...ls].reverse().find((l) => l.startsWith('ERROR'));
  return (e || ls[ls.length - 1] || '').replace(/^ERROR:\s*/, '').slice(0, 500);
}

async function cmdDownload(msg) {
  assertHttpUrl(msg.url);
  const t = await tools();
  if (!t.ytdlpPath) throw new Error('Không tìm thấy yt-dlp.');
  const jobId = String(msg.jobId);
  const outDir = resolveOutDir(msg.outDir);
  const H = Math.max(144, Math.min(4320, Number(msg.maxHeight) || 1080));
  // Audio only, converted by ffmpeg: MP3 (best VBR) or M4A (YouTube's AAC as it is).
  const audio = ['mp3', 'm4a'].includes(msg.audioFormat) ? msg.audioFormat : '';
  const fmt = audio ? (audio === 'm4a' ? 'ba[ext=m4a]/ba/b' : 'ba/b') : msg.format || `bv*[height<=${H}]+ba/b[height<=${H}]/bv*+ba/b`;
  const sort = audio || msg.format ? [] : ['-S', `res:${H}${msg.preferH264 ? ',vcodec:h264,acodec:m4a' : ''}`];
  const extract = audio ? ['-x', '--audio-format', audio, ...(audio === 'mp3' ? ['--audio-quality', '0'] : [])] : [];
  const base = msg.nameFromTitle && msg.title ? sanitize(msg.title).replace(/%/g, '%%') : '%(title).150B';
  const cookieFile = writeCookies(msg.cookies);
  const args = [
    ...ytdlpCommon(msg, cookieFile, t),
    '--no-playlist',
    '--newline',
    '--progress',
    '--no-mtime',
    '--progress-template',
    'download:PMTP|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s|%(info.format_id)s',
    '--print',
    'after_move:PMTF|%(filepath)s',
    '-f',
    fmt,
    ...sort,
    ...extract,
    '--merge-output-format',
    'mp4',
    '-o',
    path.join(outDir, `${base}%(height& [{}p]|)s.%(ext)s`),
    '--',
    msg.url,
  ];
  log('download', jobId, msg.url, fmt);
  const child = spawn(t.ytdlpPath, args, { windowsHide: true, env: childEnv() });
  const job = { child, canceled: false };
  jobs.set(jobId, job);

  const parts = [];
  const expected = fmt.includes('+') ? 2 : 1;
  let file = '';
  let errText = '';
  let lastSent = 0;
  jobEvent(jobId, { status: 'running', progress: 0, stage: 'Đang phân tích…' });

  const onLine = (l) => {
    if (l.startsWith('PMTP|')) {
      const [, pct, speed, eta, fid] = l.split('|');
      if (fid && !parts.includes(fid)) parts.push(fid);
      const idx = Math.max(0, parts.indexOf(fid));
      const p = (parseFloat(pct) || 0) / 100;
      const total = Math.max(expected, parts.length);
      const now = Date.now();
      if (now - lastSent > 400 || p >= 1) {
        lastSent = now;
        jobEvent(jobId, {
          status: 'running',
          progress: Math.min(0.99, (idx + p) / total),
          speed: (speed || '').trim().replace('Unknown', ''),
          eta: (eta || '').trim().replace('Unknown', ''),
          stage: total > 1 ? `Phần ${idx + 1}/${total}` : '',
        });
      }
    } else if (l.startsWith('PMTF|')) {
      file = l.slice(5).trim();
    } else if (/^\[ExtractAudio\]/.test(l)) {
      jobEvent(jobId, { status: 'running', stage: `Đang chuyển sang ${(audio || 'âm thanh').toUpperCase()}…`, speed: '', eta: '' });
    } else if (/^\[Merger\]|^\[VideoConvertor\]/.test(l)) {
      jobEvent(jobId, { status: 'running', stage: 'Đang ghép video + audio…', speed: '', eta: '' });
    } else if (/^ERROR/.test(l)) {
      errText += `${l}\n`;
    }
  };
  lines(child.stdout, onLine);
  lines(child.stderr, (l) => {
    errText += `${l}\n`;
    if (errText.length > 20000) errText = errText.slice(-10000);
  });

  child.on('error', (e) => {
    jobs.delete(jobId);
    rmQuiet(cookieFile);
    jobEvent(jobId, { status: 'error', error: e.message });
    maybeExit();
  });
  child.on('close', (code) => {
    jobs.delete(jobId);
    rmQuiet(cookieFile);
    if (job.canceled) jobEvent(jobId, { status: 'canceled', error: '' });
    else if (code === 0) jobEvent(jobId, { status: 'done', progress: 1, file, stage: '', speed: '', eta: '' });
    else jobEvent(jobId, { status: 'error', error: lastError(errText) || `yt-dlp thoát với mã ${code}` });
    log('download done', jobId, code, file);
    maybeExit();
  });
  return { started: true };
}

/**
 * Runs ffmpeg to put one video and one audio input into a single file (stream copy).
 * Tries `ext` first and falls back to MKV, which accepts almost any codec pair.
 * inputArgs: ffmpeg arguments for both inputs, e.g. ['-i', a, '-i', b].
 */
function ffmpegJoin({ jobId, ffmpegPath, inputArgs, outDir, title, ext, stage }) {
  const tryOnce = (fmt) =>
    new Promise((resolve) => {
      const out = uniquePath(path.join(outDir, `${sanitize(title)}.${fmt}`));
      const args = ['-hide_banner', '-nostdin', '-y', '-fflags', '+genpts', ...inputArgs, '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy'];
      if (fmt === 'mp4') args.push('-movflags', '+faststart');
      args.push(out);
      const child = spawn(ffmpegPath, args, { windowsHide: true });
      const job = { child, canceled: false };
      jobs.set(jobId, job);
      let duration = 0;
      let err = '';
      lines(child.stderr, (l) => {
        err = `${err}${l}\n`.slice(-8000);
        const d = l.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
        if (d && !duration) duration = +d[1] * 3600 + +d[2] * 60 + +d[3];
        const tm = l.match(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/);
        if (tm && duration) jobEvent(jobId, { status: 'running', progress: Math.min(0.99, (+tm[1] * 3600 + +tm[2] * 60 + +tm[3]) / duration), stage });
      });
      child.on('error', (e) => resolve({ ok: false, error: e.message, out }));
      child.on('close', (code) => {
        jobs.delete(jobId);
        if (job.canceled) return resolve({ ok: false, canceled: true, out });
        resolve(code === 0 ? { ok: true, out } : { ok: false, error: lastError(err), out });
      });
    });
  return (async () => {
    let r = await tryOnce(ext);
    if (!r.ok && !r.canceled && ext !== 'mkv' && ext !== 'webm') {
      rmQuiet(r.out);
      r = await tryOnce('mkv');
    }
    if (!r.ok) rmQuiet(r.out);
    return r;
  })();
}

async function cmdMerge(msg) {
  const t = await tools();
  if (!t.ffmpegPath) throw new Error('Không tìm thấy ffmpeg.');
  const jobId = String(msg.jobId);
  for (const f of [msg.video, msg.audio]) {
    if (!f || !path.isAbsolute(f) || !fs.existsSync(f)) throw new Error(`Không thấy file: ${f}`);
    if (!MSE_NAME.test(path.basename(f))) throw new Error('Chỉ ghép file do PMT ghi.');
  }
  const vExt = path.extname(msg.video).toLowerCase();
  const aExt = path.extname(msg.audio).toLowerCase();
  const webm = vExt === '.webm' && (aExt === '.weba' || aExt === '.webm');
  const mp4 = vExt === '.mp4' && aExt === '.m4a';
  const outDir = msg.outDir ? resolveOutDir(msg.outDir) : path.dirname(msg.video);
  (async () => {
    jobEvent(jobId, { status: 'running', progress: 0, stage: 'Đang ghép (ffmpeg)…' });
    const r = await ffmpegJoin({
      jobId,
      ffmpegPath: t.ffmpegPath,
      inputArgs: ['-i', msg.video, '-i', msg.audio],
      outDir,
      title: msg.title,
      ext: webm ? 'webm' : mp4 ? 'mp4' : 'mkv',
      stage: 'Đang ghép (ffmpeg)…',
    });
    if (r.canceled) jobEvent(jobId, { status: 'canceled' });
    else if (r.ok) {
      if (msg.deleteSources) {
        rmQuiet(msg.video);
        rmQuiet(msg.audio);
      }
      jobEvent(jobId, { status: 'done', progress: 1, file: r.out, stage: '' });
    } else jobEvent(jobId, { status: 'error', error: `Ghép thất bại: ${r.error}` });
    maybeExit();
  })();
  return { started: true };
}

/** Header values go into one ffmpeg argument: no line breaks allowed inside them. */
const headerValue = (v) => String(v || '').replace(/[\r\n]+/g, ' ').trim();

/** ffmpeg input options for one http(s) URL: only network protocols, page headers, reconnects. */
function httpInputArgs(url, { referer, userAgent } = {}) {
  assertHttpUrl(url);
  const a = ['-protocol_whitelist', 'https,http,tls,tcp,crypto', '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5'];
  if (userAgent) a.push('-user_agent', headerValue(userAgent));
  if (referer && /^https?:/i.test(referer)) a.push('-headers', `Referer: ${headerValue(referer)}\r\n`);
  a.push('-i', url);
  return a;
}

/** Joins a video-only and an audio-only URL (DASH tracks) into one file with ffmpeg. */
async function cmdMux(msg) {
  const t = await tools();
  if (!t.ffmpegPath) throw new Error('Không tìm thấy ffmpeg.');
  const jobId = String(msg.jobId);
  const opts = { referer: msg.referer, userAgent: msg.userAgent };
  const inputArgs = [...httpInputArgs(msg.video, opts), ...httpInputArgs(msg.audio, opts)];
  const outDir = resolveOutDir(msg.outDir);
  (async () => {
    jobEvent(jobId, { status: 'running', progress: 0, stage: 'Đang tải và ghép (ffmpeg)…' });
    const r = await ffmpegJoin({ jobId, ffmpegPath: t.ffmpegPath, inputArgs, outDir, title: msg.title, ext: 'mp4', stage: 'Đang tải và ghép (ffmpeg)…' });
    if (r.canceled) jobEvent(jobId, { status: 'canceled' });
    else if (r.ok) jobEvent(jobId, { status: 'done', progress: 1, file: r.out, stage: '' });
    else jobEvent(jobId, { status: 'error', error: `Ghép thất bại: ${r.error}` });
    log('mux done', jobId, r.ok, r.out);
    maybeExit();
  })();
  return { started: true };
}


// ------------------------------------------------------------------ save folder
/** Absolute folder that exists (created if needed) and accepts new files. */
function writableDir(dir) {
  const d = String(dir || '').trim();
  if (!d || !path.isAbsolute(d)) throw new Error('Cần đường dẫn đầy đủ, ví dụ D:\\Video\\PMT.');
  const full = path.resolve(d);
  fs.mkdirSync(full, { recursive: true });
  if (!fs.statSync(full).isDirectory()) throw new Error('Đường dẫn không phải thư mục.');
  const probe = path.join(full, `.pmt-write-test-${process.pid}`);
  try {
    fs.writeFileSync(probe, '');
  } catch {
    throw new Error('Không ghi được vào thư mục này (thiếu quyền?).');
  } finally {
    rmQuiet(probe);
  }
  return full;
}

function cmdCheckDir(msg) {
  return { path: writableDir(msg.dir) };
}

const PICK_PS = [
  'Add-Type -AssemblyName System.Windows.Forms',
  '[System.Windows.Forms.Application]::EnableVisualStyles()',
  '$owner = New-Object System.Windows.Forms.Form',
  '$owner.TopMost = $true',
  '$owner.ShowInTaskbar = $false',
  '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
  "$d.Description = 'Chọn thư mục lưu file của PMT'",
  '$d.ShowNewFolderButton = $true',
  'if ($env:PMT_START -and (Test-Path -LiteralPath $env:PMT_START)) { $d.SelectedPath = $env:PMT_START }',
  "if ($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; [Console]::Out.Write($d.SelectedPath) }",
].join('; ');

/** Shows the system folder picker; resolves to the chosen path or '' when canceled. */
function cmdPickFolder(msg) {
  const start = msg.start && path.isAbsolute(String(msg.start)) ? String(msg.start) : '';
  let bin;
  let args;
  if (IS_WIN) {
    bin = 'powershell.exe';
    args = ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-Command', PICK_PS];
  } else if (process.platform === 'darwin') {
    bin = 'osascript';
    args = ['-e', 'POSIX path of (choose folder with prompt "Chọn thư mục lưu file của PMT")'];
  } else {
    bin = 'zenity';
    args = ['--file-selection', '--directory', '--title=Chọn thư mục lưu file của PMT', ...(start ? [`--filename=${start}/`] : [])];
  }
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true, env: { ...process.env, PMT_START: start } });
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => reject(new Error(`Không mở được hộp thoại chọn thư mục: ${e.message}`)));
    child.on('close', (code) => {
      let picked = out.trim();
      if (picked.length > 3) picked = picked.replace(/[\\/]+$/, ''); // keep "C:\" as is
      if (picked) {
        try {
          resolve({ path: writableDir(picked) });
        } catch (e) {
          reject(e);
        }
      } else if (code === 0 || code === 1) {
        resolve({ path: '', canceled: true });
      } else {
        reject(new Error(lastError(err) || `Hộp thoại thoát với mã ${code}`));
      }
    });
  });
}

function sleepMs(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** Moves a finished browser download into the chosen folder (optionally a subfolder of it). */
async function cmdMove(msg) {
  const src = String(msg.src || '');
  if (!path.isAbsolute(src) || !fs.existsSync(src) || !fs.statSync(src).isFile()) throw new Error('Không thấy file vừa tải.');
  const root = writableDir(msg.dir);
  const sub = String(msg.sub || '')
    .split(/[\\/]+/)
    .filter((x) => x.trim() && x !== '.' && x !== '..')
    .map((x) => sanitize(x, 80));
  const dir = path.join(root, ...sub);
  fs.mkdirSync(dir, { recursive: true });
  const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
  // The chosen folder may be the very folder the browser saved into.
  if (same(path.resolve(path.dirname(src)), path.resolve(dir))) return { path: src };
  // "name" is the name PMT asked for; the browser may have added " (1)" because of a file
  // in Downloads that has nothing to do with the chosen folder.
  const want = msg.name ? `${sanitize(path.parse(path.basename(String(msg.name))).name, 150)}${path.extname(src)}` : path.basename(src);
  const dest = uniquePath(path.join(dir, want));
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(src, dest);
      break;
    } catch (e) {
      if (e.code === 'EXDEV') {
        fs.copyFileSync(src, dest);
        fs.unlinkSync(src);
        break;
      }
      // Antivirus or the browser may still hold the file for a moment.
      if ((e.code === 'EBUSY' || e.code === 'EPERM' || e.code === 'EACCES') && attempt < 5) {
        await sleepMs(400 * (attempt + 1));
        continue;
      }
      throw new Error(`Không chuyển được file: ${e.message}`);
    }
  }
  return { path: dest };
}

function cmdCancel(msg) {
  const job = jobs.get(String(msg.jobId));
  if (!job) return { ok: false };
  job.canceled = true;
  killTree(job.child);
  return { ok: true };
}

function cmdReveal(msg) {
  const p = String(msg.path || '');
  if (!path.isAbsolute(p) || !fs.existsSync(p)) throw new Error('File không còn tồn tại.');
  if (IS_WIN) {
    spawn('explorer.exe', [`/select,"${p}"`], { windowsVerbatimArguments: true, detached: true, stdio: 'ignore' }).unref();
  } else {
    spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [path.dirname(p)], { detached: true, stdio: 'ignore' }).unref();
  }
  return { ok: true };
}

async function handle(msg) {
  const { id, cmd } = msg;
  try {
    let data;
    switch (cmd) {
      case 'ping': {
        const t = await tools();
        data = { version: VERSION, ytdlp: t.ytdlp, ffmpeg: t.ffmpeg, defaultOutDir: defaultOutDir(), platform: process.platform, node: process.version };
        break;
      }
      case 'info':
        data = await cmdInfo(msg);
        break;
      case 'download':
        data = await cmdDownload(msg);
        break;
      case 'merge':
        data = await cmdMerge(msg);
        break;
      case 'mux':
        data = await cmdMux(msg);
        break;
      case 'cancel':
        data = cmdCancel(msg);
        break;
      case 'reveal':
        data = cmdReveal(msg);
        break;
      case 'pick-folder':
        data = await cmdPickFolder(msg);
        break;
      case 'check-dir':
        data = cmdCheckDir(msg);
        break;
      case 'move':
        data = await cmdMove(msg);
        break;
      default:
        throw new Error(`Lệnh không hỗ trợ: ${cmd}`);
    }
    send({ type: 'result', id, ok: true, data });
  } catch (e) {
    log('error', cmd, e?.message);
    send({ type: 'result', id, ok: false, error: String(e?.message || e) });
  }
}

log(`started v${VERSION} node ${process.version} args=${process.argv.slice(2).join(' ')}`);
