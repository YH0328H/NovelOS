import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { approvedBrandLogo } from '../src/brand-asset.ts';

export function verifyBrandAsset(manifest, load) {
  if (
    manifest?.schemaVersion === 1 &&
    manifest.status === 'placeholder' &&
    manifest.logo === null
  ) {
    return;
  }
  const asset = approvedBrandLogo(manifest);
  if (!asset) throw new Error('Invalid brand manifest');
  const bytes = load(asset.file);
  const pngHeader = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  if (
    bytes.length !== asset.bytes ||
    createHash('sha256').update(bytes).digest('hex') !== asset.sha256 ||
    bytes.length < 33 ||
    !bytes.subarray(0, 16).equals(pngHeader) ||
    bytes.readUInt32BE(16) !== bytes.readUInt32BE(20) ||
    bytes.readUInt32BE(16) < 32 ||
    bytes.readUInt32BE(16) > 512
  ) {
    throw new Error('Brand PNG failed size, checksum, or square-dimension checks');
  }
}

if (import.meta.main) {
  const manifest = JSON.parse(
    readFileSync(new URL('../src/brand-assets.json', import.meta.url), 'utf8'),
  );
  verifyBrandAsset(manifest, (name) => {
    const file = new URL(`../public/assets/brand/${name}`, import.meta.url);
    if (!lstatSync(file).isFile()) throw new Error('Expected a regular local brand file');
    return readFileSync(file);
  });
}
