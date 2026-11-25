export type ApprovedBrandLogo = {
  file: string;
  sha256: string;
  bytes: number;
  approvalRef: string;
  licenseRef: string;
};

export function approvedBrandLogo(manifest: unknown): ApprovedBrandLogo | null {
  if (
    !manifest ||
    typeof manifest !== 'object' ||
    !('schemaVersion' in manifest) ||
    manifest.schemaVersion !== 1 ||
    !('status' in manifest) ||
    manifest.status !== 'approved' ||
    !('logo' in manifest) ||
    !manifest.logo ||
    typeof manifest.logo !== 'object'
  ) {
    return null;
  }
  const logo = manifest.logo as Record<string, unknown>;
  const { file, sha256, bytes, approvalRef, licenseRef } = logo;
  if (
    typeof file !== 'string' ||
    !/^nos_brand_logo_v[1-9]\d*-(?:0|[1-9]\d*)\.png$/.test(file) ||
    typeof sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(sha256) ||
    typeof bytes !== 'number' ||
    !Number.isSafeInteger(bytes) ||
    bytes <= 0 ||
    bytes > 128 * 1024 ||
    typeof approvalRef !== 'string' ||
    !approvalRef.trim() ||
    typeof licenseRef !== 'string' ||
    !licenseRef.trim()
  ) {
    return null;
  }
  return { file, sha256, bytes, approvalRef, licenseRef };
}
