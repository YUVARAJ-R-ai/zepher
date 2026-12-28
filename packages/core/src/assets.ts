import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execFileSync } from 'child_process';
import yaml from 'yaml';
import { ZEPHER_DIR, ASSETS_LOCKFILE } from './constants.js';
import { AssetsLockfile, AssetPointer } from './types.js';
import { atomicWrite } from './atomic.js';
import { ensureGitIgnored } from './vault.js';

export function getAssetsLockfilePath(projectRoot: string): string {
  return path.join(projectRoot, ZEPHER_DIR, ASSETS_LOCKFILE);
}

export function loadAssetsLockfile(projectRoot: string): AssetsLockfile {
  const filePath = getAssetsLockfilePath(projectRoot);
  if (!fs.existsSync(filePath)) {
    return { version: '1.0', assets: {} };
  }
  let parsed: any;
  try {
    parsed = yaml.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch { /* Reported below. */ }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`${ASSETS_LOCKFILE} is damaged, so nothing was changed. Bring back a good copy (for example: git checkout ${ZEPHER_DIR}/${ASSETS_LOCKFILE}) and try again.`);
  }
  return { version: '1.0', assets: parsed.assets || {} };
}

export function saveAssetsLockfile(projectRoot: string, lockfile: AssetsLockfile): void {
  const filePath = getAssetsLockfilePath(projectRoot);
  atomicWrite(filePath, yaml.stringify(lockfile));
}

const BLOB_DIR = `${ZEPHER_DIR}/assets/blobs`;

/** Reads in pieces, because these files can be larger than Node can load at once. */
function fileSha256(file: string): string {
  const hash = crypto.createHash('sha256');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const fd = fs.openSync(file, 'r');
  try {
    for (let n; (n = fs.readSync(fd, buffer)) > 0;) hash.update(buffer.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

/** The lockfile is repo content: never let it point outside the blob store. */
const isBlobLocation = (location: string): boolean =>
  path.posix.dirname(location) === BLOB_DIR && /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(path.posix.basename(location));

export function trackAsset(
  projectRoot: string,
  relPath: string,
  options: { tag?: string; storage?: 'local' | 'r2' | 's3' | 'ssh' } = {}
): { success: boolean; message: string; pointer?: AssetPointer } {
  const normalizedRelPath = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const fullPath = path.join(projectRoot, normalizedRelPath);
  if (!fs.existsSync(fullPath)) {
    return { success: false, message: `Asset file "${normalizedRelPath}" does not exist.` };
  }

  const stat = fs.statSync(fullPath);
  if (stat.isDirectory()) {
    return {
      success: false,
      message: `"${normalizedRelPath}" is a directory. Zepher Asset Hub tracks individual binary files or archives. Please bundle the directory first (e.g. tar -czf ${normalizedRelPath}.tar.gz ${normalizedRelPath}/).`
    };
  }
  const sha256 = fileSha256(fullPath);

  const lockfile = loadAssetsLockfile(projectRoot);

  const pointer: AssetPointer = {
    path: normalizedRelPath,
    sha256,
    size: stat.size,
    storage: options.storage || 'local',
    location: `${BLOB_DIR}/${sha256.slice(0, 16)}`,
    tag: options.tag,
    updatedAt: new Date().toISOString()
  };

  lockfile.assets[normalizedRelPath] = pointer;
  saveAssetsLockfile(projectRoot, lockfile);
  ensureGitIgnored(projectRoot, normalizedRelPath);

  return {
    success: true,
    message: `Tracked asset "${normalizedRelPath}" (${(stat.size / 1024).toFixed(1)} KB) in Zepher Asset Hub.`,
    pointer
  };
}

export function stashLocalAsset(
  projectRoot: string,
  relPath: string
): { success: boolean; message: string } {
  const normalizedRelPath = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const fullPath = path.join(projectRoot, normalizedRelPath);
  if (!fs.existsSync(fullPath)) {
    return { success: false, message: `Source file "${normalizedRelPath}" not found.` };
  }

  const lockfile = loadAssetsLockfile(projectRoot);
  const pointer = lockfile.assets[normalizedRelPath];
  if (!pointer) {
    return { success: false, message: `Asset "${normalizedRelPath}" is not registered. Run "zepher asset track ${normalizedRelPath}" first.` };
  }

  if (!isBlobLocation(pointer.location)) {
    return { success: false, message: `Refusing to stash to the unsafe location "${pointer.location}".` };
  }
  // Blobs are named after their content, so a changed file must not land under the old name.
  if (fileSha256(fullPath) !== pointer.sha256) {
    return { success: false, message: `"${normalizedRelPath}" changed since it was tracked. Run "zepher asset track ${normalizedRelPath}" again, then stash it. Nothing was changed.` };
  }

  fs.mkdirSync(path.join(projectRoot, BLOB_DIR), { recursive: true });
  ensureGitIgnored(projectRoot, `${BLOB_DIR}/`);
  const destBlob = path.join(projectRoot, pointer.location);
  fs.copyFileSync(fullPath, destBlob);

  return { success: true, message: `Stashed asset "${normalizedRelPath}" to blob store (${pointer.location}).` };
}

function fetchMissingBlob(projectRoot: string, pointer: AssetPointer): { success: boolean; message: string } {
  const { location, storage } = pointer;
  if (storage !== 's3' && storage !== 'r2') {
    return {
      success: false,
      message: `Missing blob at ${location}. Run "zepher asset stash <path>" on a machine that has the file, or copy the blob there.`
    };
  }

  const envNames = storage === 's3' ? ['ZEPHER_S3_BUCKET', 'AWS_S3_BUCKET'] : ['R2_BUCKET', 'ZEPHER_S3_BUCKET'];
  const bucket = envNames.map((n) => process.env[n]).find(Boolean);
  const blobName = path.basename(location);
  const blobPath = path.join(projectRoot, location);
  const blobDir = path.join(projectRoot, BLOB_DIR);
  const bucketName = bucket ?? '<bucket>';
  const tool = storage === 's3' ? 'aws' : 'rclone';
  const source = storage === 's3' ? `s3://${bucketName}/blobs/${blobName}` : `r2:${bucketName}/blobs/${blobName}`;
  const verb = storage === 's3' ? ['s3', 'cp'] : ['copyto'];
  const manual = `${tool} ${verb.join(' ')} ${source} ${location}`;

  if (!bucket) {
    return {
      success: false,
      message: `Missing blob at ${location}. Set ${envNames.join(' or ')}, or download with:\n  ${manual}`
    };
  }

  const tmpPath = `${blobPath}.tmp`;
  fs.mkdirSync(blobDir, { recursive: true });
  // A planted <blob>.tmp (e.g. a symlink) must never be written through.
  fs.rmSync(tmpPath, { force: true });
  try {
    try {
      const args = [...verb, ...(storage === 's3' ? ['--no-progress'] : []), source, tmpPath];
      execFileSync(tool, args, { stdio: 'pipe', maxBuffer: 64 * 1024 * 1024 });
    } catch (err) {
      const e = err as NodeJS.ErrnoException & { stderr?: Buffer };
      const why = e.code === 'ENOENT'
        ? `"${tool}" is not installed`
        : `${tool} failed: ${e.stderr?.toString().split('\n')[0] || e.message}`;
      return { success: false, message: `Missing blob at ${location}; ${why}. Download manually with:\n  ${manual}` };
    }
    if (fileSha256(tmpPath) !== pointer.sha256) {
      return { success: false, message: `Downloaded blob for ${location} failed SHA-256 verification; discarded.` };
    }
    fs.renameSync(tmpPath, blobPath);
    return { success: true, message: '' };
  } finally {
    fs.rmSync(tmpPath, { force: true });
  }
}

export function restoreLocalAsset(
  projectRoot: string,
  relPath: string
): { success: boolean; message: string } {
  const normalizedRelPath = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const lockfile = loadAssetsLockfile(projectRoot);
  const pointer = lockfile.assets[normalizedRelPath];
  if (!pointer) {
    return { success: false, message: `Asset "${normalizedRelPath}" not found in assets.lock.yaml.` };
  }

  if (!isBlobLocation(pointer.location)) {
    return { success: false, message: `Refusing to use the unsafe location "${pointer.location}".` };
  }
  const blobPath = path.join(projectRoot, pointer.location);
  if (!fs.existsSync(blobPath)) {
    const fetched = fetchMissingBlob(projectRoot, pointer);
    if (!fetched.success) return fetched;
  }

  if (fileSha256(blobPath) !== pointer.sha256) {
    return { success: false, message: `Checksum verification failed for "${normalizedRelPath}".` };
  }

  const destPath = path.join(projectRoot, normalizedRelPath);
  const destDir = path.dirname(destPath);
  if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });

  fs.copyFileSync(blobPath, destPath);
  return { success: true, message: `Restored asset "${normalizedRelPath}" successfully (verified SHA-256).` };
}

export interface AssetStatus extends AssetPointer {
  blobPresent: boolean;
}

export function getAssetStatuses(projectRoot: string): AssetStatus[] {
  return Object.values(loadAssetsLockfile(projectRoot).assets).map((pointer) => ({
    ...pointer,
    blobPresent: fs.existsSync(path.join(projectRoot, pointer.location))
  }));
}
