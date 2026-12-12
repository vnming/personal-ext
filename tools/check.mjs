// Static checks: manifest references, relative imports, HTML script/link targets,
// and a syntax check (node --check) of every JS file in extension/ and helper/.
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ext = join(root, 'extension');
const errors = [];
const ok = (cond, msg) => cond || errors.push(msg);

const walk = (dir) =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? (n === 'bin' || n === 'node_modules' ? [] : walk(p)) : [p];
  });

// manifest
const m = JSON.parse(readFileSync(join(ext, 'manifest.json'), 'utf8'));
const refs = [
  ...Object.values(m.icons || {}),
  ...Object.values(m.action?.default_icon || {}),
  m.action?.default_popup,
  m.background?.service_worker,
  m.options_page,
  ...(m.content_scripts || []).flatMap((c) => [...(c.js || []), ...(c.css || [])]),
  ...(m.web_accessible_resources || []).flatMap((w) => w.resources),
].filter(Boolean);
for (const r of refs) ok(existsSync(join(ext, r)), `manifest references missing file: ${r}`);
ok(!!m.key, 'manifest has no "key" (run npm run key)');

// injected files referenced from code
const files = walk(ext).concat(walk(join(root, 'helper')));
for (const f of files.filter((x) => x.endsWith('.js'))) {
  const src = readFileSync(f, 'utf8');
  for (const mm of src.matchAll(/files:\s*\[\s*'([^']+)'/g)) ok(existsSync(join(ext, mm[1])), `${relative(root, f)}: injected file missing: ${mm[1]}`);
  for (const mm of src.matchAll(/^\s*import\s[^'"]*['"](\.[^'"]+)['"]/gm)) {
    ok(existsSync(resolve(dirname(f), mm[1])), `${relative(root, f)}: import not found: ${mm[1]}`);
  }
}

// html
for (const f of files.filter((x) => x.endsWith('.html'))) {
  const src = readFileSync(f, 'utf8');
  for (const mm of src.matchAll(/(?:src|href)="([^"#:]+)"/g)) ok(existsSync(resolve(dirname(f), mm[1])), `${relative(root, f)}: missing ${mm[1]}`);
}

// syntax
for (const f of files.filter((x) => /\.(m?js)$/.test(x))) {
  try {
    execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
  } catch (e) {
    errors.push(`${relative(root, f)}: syntax error\n${String(e.stderr || e.message).split('\n').slice(0, 6).join('\n')}`);
  }
}

if (errors.length) {
  console.error(`FAILED (${errors.length})\n- ${errors.join('\n- ')}`);
  process.exit(1);
}
console.log(`OK – ${files.length} files checked`);
