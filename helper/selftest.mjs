// Starts host.js the way Chrome does (stdio + length-prefixed JSON), sends "ping"
// and prints what the helper found. Exit code 0 = helper works.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const child = spawn(process.execPath, [path.join(here, 'host.js'), 'chrome-extension://selftest/'], { stdio: ['pipe', 'pipe', 'ignore'] });

function sendMsg(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  child.stdin.write(Buffer.concat([head, body]));
}

let buf = Buffer.alloc(0);
const timer = setTimeout(() => {
  console.error('  Helper khong phan hoi sau 30 giay.');
  child.kill();
  process.exit(1);
}, 30000);

child.stdout.on('data', (d) => {
  buf = Buffer.concat([buf, d]);
  if (buf.length < 4) return;
  const len = buf.readUInt32LE(0);
  if (buf.length < 4 + len) return;
  const msg = JSON.parse(buf.subarray(4, 4 + len).toString('utf8'));
  clearTimeout(timer);
  child.stdin.end();
  if (!msg.ok) {
    console.error('  Loi:', msg.error);
    process.exit(1);
  }
  const d2 = msg.data;
  console.log(`  helper ${d2.version} | node ${d2.node}`);
  console.log(`  yt-dlp : ${d2.ytdlp || 'KHONG CO'}`);
  console.log(`  ffmpeg : ${d2.ffmpeg || 'KHONG CO'}`);
  console.log(`  luu vao: ${d2.defaultOutDir}`);
  process.exit(0);
});

sendMsg({ id: 1, cmd: 'ping' });
