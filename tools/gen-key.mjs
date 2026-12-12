// Generates an RSA key pair and writes the public key into extension/manifest.json ("key"),
// so the unpacked extension has a stable ID on every machine and in both Chrome and Edge.
// The private key is saved to .keys/ (git-ignored); it is only needed to pack a .crx.
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { extensionIdFromKey } from './ext-id.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = join(root, 'extension', 'manifest.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

if (manifest.key && !process.argv.includes('--force')) {
  console.log('manifest.json already has a key. ID:', extensionIdFromKey(manifest.key));
  console.log('Use --force to replace it (this changes the extension ID).');
  process.exit(0);
}

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const der = publicKey.export({ type: 'spki', format: 'der' });
manifest.key = der.toString('base64');
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

const keysDir = join(root, '.keys');
if (!existsSync(keysDir)) mkdirSync(keysDir);
writeFileSync(join(keysDir, 'pmt.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }));

console.log('Wrote key to manifest.json. Extension ID:', extensionIdFromKey(manifest.key));
