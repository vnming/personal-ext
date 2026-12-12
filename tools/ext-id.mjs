// Computes the Chrome extension ID from the base64 public key in manifest.json.
// ID = first 16 bytes of SHA-256(DER public key), hex digits 0-f mapped to letters a-p.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

export function extensionIdFromKey(base64Key) {
  const hex = createHash('sha256').update(Buffer.from(base64Key, 'base64')).digest('hex').slice(0, 32);
  return [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const manifest = JSON.parse(readFileSync(join(root, 'extension', 'manifest.json'), 'utf8'));
  if (!manifest.key) {
    console.error('manifest.json has no "key". Run: npm run key');
    process.exit(1);
  }
  console.log(extensionIdFromKey(manifest.key));
}
