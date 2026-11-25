import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { verifyBrandAsset } from '../scripts/check-brand-asset.mjs';
import { approvedBrandLogo } from '../src/brand-asset.ts';

const pngHeader = Buffer.alloc(33);
Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(pngHeader);
pngHeader.writeUInt32BE(32, 16);
pngHeader.writeUInt32BE(32, 20);
const logo = {
  file: 'nos_brand_logo_v1-0.png',
  sha256: createHash('sha256').update(pngHeader).digest('hex'),
  bytes: pngHeader.length,
  approvalRef: 'synthetic-review',
  licenseRef: 'synthetic-license',
};
const approved = { schemaVersion: 1, status: 'approved', logo };

test('placeholder has no file or network dependency; unsafe descriptors are rejected', () => {
  const placeholder = { schemaVersion: 1, status: 'placeholder', logo: null };
  assert.equal(approvedBrandLogo(placeholder), null);
  verifyBrandAsset(placeholder, () => assert.fail('placeholder unexpectedly attempted a load'));
  for (const file of [
    '../logo.png',
    'https://example.invalid/logo.png',
    'nos_brand_logo_v1-0.svg',
  ]) {
    assert.equal(approvedBrandLogo({ ...approved, logo: { ...logo, file } }), null);
  }
  assert.equal(approvedBrandLogo({ ...approved, logo: { ...logo, licenseRef: '' } }), null);
});

test('approved descriptor uses a versioned local filename and checks size, hash and PNG header', () => {
  assert.deepEqual(approvedBrandLogo(approved), logo);
  verifyBrandAsset(approved, (name) => {
    assert.equal(name, logo.file);
    return pngHeader;
  });
  assert.throws(() => verifyBrandAsset(approved, () => Buffer.alloc(33)), /checksum/);
  assert.throws(() => verifyBrandAsset(approved, () => pngHeader.subarray(0, 16)), /size/);
  const weak = Buffer.from(pngHeader);
  weak.writeUInt32BE(31, 20);
  const wrongSize = { ...logo, sha256: createHash('sha256').update(weak).digest('hex') };
  assert.throws(() => verifyBrandAsset({ ...approved, logo: wrongSize }, () => weak), /dimension/);
});
