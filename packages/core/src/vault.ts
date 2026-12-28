import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import yaml from 'yaml';
import { ZEPHER_DIR, LOCAL_DIR, VAULT_DIR, VAULT_CONFIG_FILE, VAULT_LOCKFILE } from './constants.js';
import { VaultConfig, VaultLockfile, VaultFileType } from './types.js';
import { acquireLock, atomicWrite, LockBusyError } from './atomic.js';
import { reconcileEnvFiles, Side } from './env-file.js';

// --- File & Config Management ---

export function getVaultDir(projectRoot: string): string {
  return path.join(projectRoot, ZEPHER_DIR, VAULT_DIR);
}

export function getVaultConfigPath(projectRoot: string): string {
  return path.join(projectRoot, ZEPHER_DIR, VAULT_CONFIG_FILE);
}

export function getVaultLockfilePath(projectRoot: string): string {
  return path.join(projectRoot, ZEPHER_DIR, VAULT_LOCKFILE);
}

/** Errors whose text is written by us, so it is safe to show. Anything else may quote file content. */
class VaultError extends Error {}
class WrongPasswordError extends VaultError {}

const safeMessage = (err: any): string =>
  err instanceof VaultError || err instanceof LockBusyError ? err.message : `unexpected problem${err?.code ? ` (${err.code})` : ''}`;

/** Returns undefined when the file does not exist. A damaged or newer file is an error, never an empty list. */
function readVaultYaml(filePath: string): any {
  if (!fs.existsSync(filePath)) return undefined;
  const name = path.basename(filePath);
  let parsed: any;
  try {
    parsed = yaml.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch {
    parsed = null;
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new VaultError(`${name} is damaged, so nothing was changed. Bring back a good copy (for example: git checkout ${ZEPHER_DIR}/${name}) and try again.`);
  }
  if (parsed.version !== undefined && Number(parsed.version) !== 1) {
    throw new VaultError(`${name} was made by a newer Zepher. Update Zepher, then try again. Nothing was changed.`);
  }
  return parsed;
}

/** Exists when the vault is opened with personal keys instead of a shared password. */
export function getVaultAccessPath(projectRoot: string): string {
  return path.join(projectRoot, ZEPHER_DIR, 'vault-access.json');
}

export function loadVaultConfig(projectRoot: string): VaultConfig {
  const parsed = readVaultYaml(getVaultConfigPath(projectRoot));
  return {
    version: '1.0',
    members: Array.isArray(parsed?.members) ? parsed.members : [],
    items: Array.isArray(parsed?.items) ? parsed.items : []
  };
}

export function saveVaultConfig(projectRoot: string, config: VaultConfig): void {
  atomicWrite(getVaultConfigPath(projectRoot), yaml.stringify(config));
}

export function loadVaultLockfile(projectRoot: string): VaultLockfile {
  return { version: '1.0', files: readVaultYaml(getVaultLockfilePath(projectRoot))?.files || {} };
}

export function saveVaultLockfile(projectRoot: string, lockfile: VaultLockfile): void {
  atomicWrite(getVaultLockfilePath(projectRoot), yaml.stringify(lockfile));
}

// --- Local state: what this computer last sealed or opened. Never shared. ---

type LocalState = Record<string, { sha256: string; sealedAt: string }>;

const localDir = (projectRoot: string): string => path.join(projectRoot, ZEPHER_DIR, LOCAL_DIR);

function loadLocalState(projectRoot: string): LocalState {
  try {
    return JSON.parse(fs.readFileSync(path.join(localDir(projectRoot), 'vault-state.json'), 'utf-8')) || {};
  } catch {
    return {}; // Only used to tell whether a file changed; without it the file counts as changed.
  }
}

function saveLocalState(projectRoot: string, state: LocalState): void {
  atomicWrite(path.join(localDir(projectRoot), 'vault-state.json'), JSON.stringify(state, null, 2), 0o600);
}

function withVaultLock<T>(projectRoot: string, work: () => T): T {
  ensureGitIgnored(projectRoot, `${ZEPHER_DIR}/${LOCAL_DIR}/`);
  const lock = acquireLock(path.join(localDir(projectRoot), 'vault.lock'));
  try {
    return work();
  } finally {
    lock.release();
  }
}

const hasVault = (projectRoot: string): boolean =>
  fs.existsSync(getVaultConfigPath(projectRoot)) || fs.existsSync(getVaultLockfilePath(projectRoot));

const sha256 = (data: Buffer | string): string => crypto.createHash('sha256').update(data).digest('hex');

// --- Git Shield: Ensure Tracked Files Are Ignored ---

export function ensureGitIgnored(projectRoot: string, relativePath: string): boolean {
  const gitignorePath = path.join(projectRoot, '.gitignore');
  let content = '';
  if (fs.existsSync(gitignorePath)) {
    content = fs.readFileSync(gitignorePath, 'utf-8');
  }

  const normalized = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  const lines = content.split('\n').map(l => l.trim());

  if (lines.includes(normalized) || lines.includes(`/${normalized}`)) {
    return false; // Already ignored
  }

  if (content && !content.endsWith('\n')) fs.appendFileSync(gitignorePath, '\n', 'utf-8');
  const header = '\n# Zepher Vault Protected Files (Do Not Commit Plaintext)\n';
  const addition = content.includes('# Zepher Vault Protected Files') ? `${normalized}\n` : `${header}${normalized}\n`;

  fs.appendFileSync(gitignorePath, addition, 'utf-8');
  return true;
}

// --- Track New File in Vault ---

export function trackVaultFile(
  projectRoot: string,
  relPath: string,
  type: VaultFileType = 'secret',
  autoSeal: boolean = true
): { success: boolean; message: string } {
  const normalizedRelPath = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  let fullPath: string;
  try {
    fullPath = resolveSource(projectRoot, normalizedRelPath);
  } catch (err: any) {
    return { success: false, message: `"${normalizedRelPath}" cannot be tracked: ${safeMessage(err)}` };
  }
  if (!fs.existsSync(fullPath)) {
    return { success: false, message: `File "${normalizedRelPath}" does not exist in project root.` };
  }

  const stat = fs.statSync(fullPath);
  if (stat.isDirectory()) {
    return {
      success: false,
      message: `"${normalizedRelPath}" is a directory. Zepher Vault tracks individual files. Either track files individually or bundle the directory first (e.g. tar -czf ${normalizedRelPath}.tar.gz ${normalizedRelPath}/ && zepher vault track ${normalizedRelPath}.tar.gz).`
    };
  }

  try {
    withVaultLock(projectRoot, () => {
      const config = loadVaultConfig(projectRoot);
      const existingIdx = config.items.findIndex(i => i.path === normalizedRelPath);

      if (existingIdx !== -1) {
        config.items[existingIdx].type = type;
        config.items[existingIdx].autoSeal = autoSeal;
      } else {
        config.items.push({ path: normalizedRelPath, type, autoSeal });
      }

      saveVaultConfig(projectRoot, config);
      ensureGitIgnored(projectRoot, normalizedRelPath);
    });
  } catch (err: any) {
    return { success: false, message: safeMessage(err) };
  }

  return { success: true, message: `Tracked "${normalizedRelPath}" as ${type} in Zepher Vault and added to .gitignore.` };
}

// --- Cryptographic Envelope (AES-256-GCM + PBKDF2) ---

export interface EncryptedEnvelope {
  version: '1.0';
  targetPath: string;
  algorithm: 'aes-256-gcm';
  iv: string;
  tag: string;
  salt: string;
  encryptedData: string;
  /** Only in vaults made by 0.3.1 and older: a fingerprint of the plain file. */
  checksum?: string;
}

function deriveKey(passphrase: string, salt: Buffer): Buffer {
  return crypto.pbkdf2Sync(passphrase, salt, 100000, 32, 'sha256');
}

export function encryptPayload(data: Buffer | string, passphrase: string, targetPath: string): EncryptedEnvelope {
  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf-8');
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = deriveKey(passphrase, salt);

  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(buffer), cipher.final()]);
  const tag = cipher.getAuthTag();

  return {
    version: '1.0',
    targetPath,
    algorithm: 'aes-256-gcm',
    iv: iv.toString('hex'),
    tag: tag.toString('hex'),
    salt: salt.toString('hex'),
    encryptedData: encrypted.toString('base64')
  };
}

export function decryptPayload(envelope: EncryptedEnvelope, passphrase: string): Buffer {
  const salt = Buffer.from(envelope.salt, 'hex');
  const iv = Buffer.from(envelope.iv, 'hex');
  const tag = Buffer.from(envelope.tag, 'hex');
  const encryptedData = Buffer.from(envelope.encryptedData, 'base64');
  const key = deriveKey(passphrase, salt);

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encryptedData), decipher.final()]);
}

// --- Seal & Unseal Vault Files ---

/** The password old versions used when none was given. It is public, so it only serves to open old vaults. */
export const OLD_DEFAULT_PASSPHRASE = 'zepher-team-key';

function weakPassphrase(passphrase: string | undefined): string | undefined {
  if (!passphrase || !passphrase.trim()) return 'No password given. Nothing was sealed.';
  if (passphrase === OLD_DEFAULT_PASSPHRASE) return 'That password is printed in the public Zepher code. Choose your own. Nothing was sealed.';
  return undefined;
}

const MIN_PASSPHRASE = 12;
/** Only for a password that is new to the vault, so vaults with a shorter one keep working. */
function shortPassphrase(passphrase: string): string | undefined {
  if (passphrase.trim().length >= MIN_PASSPHRASE) return undefined;
  return `A new vault password needs at least ${MIN_PASSPHRASE} characters, because anyone who gets the locked files can keep guessing. Nothing was sealed.`;
}

/** The path hash keeps names apart that differ only in punctuation, such as a/.env and a.env. */
function envelopeName(relPath: string): string {
  const readable = relPath.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  return `${readable}-${sha256(relPath).slice(0, 8)}`;
}

const toPosix = (p: string): string => p.replace(/\\/g, '/');

/** Full path of a project file, refusing anything that would land outside the project. */
function resolveInside(projectRoot: string, relPath: string): string {
  const rel = toPosix(relPath);
  const root = fs.realpathSync(projectRoot);
  const full = path.resolve(root, rel);
  let parent = path.dirname(full);
  while (!fs.existsSync(parent)) parent = path.dirname(parent);
  const outside = (p: string): boolean => p !== root && !p.startsWith(root + path.sep);
  if (path.posix.isAbsolute(rel) || path.win32.isAbsolute(rel) || full === root || outside(full)
    || outside(fs.realpathSync(parent)) || rel.split('/').some(part => part.toLowerCase() === '.git')) {
    throw new VaultError('it points outside the project, so it was skipped. If you did not add it, someone may have tampered with this vault.');
  }
  return full;
}

/** Like resolveInside, for reading: the file must not be a link that leads out of the project either. */
function resolveSource(projectRoot: string, relPath: string): string {
  const full = resolveInside(projectRoot, relPath);
  if (fs.existsSync(full)) resolveInside(projectRoot, path.relative(fs.realpathSync(projectRoot), fs.realpathSync(full)));
  return full;
}

function openEnvelope(projectRoot: string, relPath: string, envelopeFile: string, passphrases: string[]): Buffer {
  const envelopePath = resolveInside(projectRoot, envelopeFile);
  if (!fs.existsSync(envelopePath)) throw new VaultError(`its locked copy (${envelopeFile}) is missing.`);
  let envelope: EncryptedEnvelope;
  try {
    envelope = JSON.parse(fs.readFileSync(envelopePath, 'utf-8'));
  } catch {
    throw new VaultError(`its locked copy (${envelopeFile}) is damaged.`);
  }
  if (toPosix(String(envelope?.targetPath)) !== toPosix(relPath)) {
    throw new VaultError(`its locked copy was replaced by "${envelope?.targetPath}" (a bug in old versions). Run "zepher vault seal" on a computer that still has ${relPath}.`);
  }
  for (const passphrase of passphrases) {
    try {
      return decryptPayload(envelope, passphrase);
    } catch { /* Wrong password or damaged: try the next one. */ }
  }
  throw new WrongPasswordError('the password is wrong or the locked copy is damaged.');
}

/** Copies a vault made by 0.3.1 or older aside before its files change shape. */
function backupLegacyVault(projectRoot: string, lockfile: VaultLockfile): void {
  if (!Object.values(lockfile.files).some(e => e.sha256)) return;
  const dir = path.join(localDir(projectRoot), `vault-backup-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  fs.mkdirSync(dir, { recursive: true });
  for (const from of [getVaultConfigPath(projectRoot), getVaultLockfilePath(projectRoot), getVaultDir(projectRoot)]) {
    if (fs.existsSync(from)) fs.cpSync(from, path.join(dir, path.basename(from)), { recursive: true });
  }
}

/** Saves the new list, then removes locked copies that only the old list used. */
function swapLockfile(projectRoot: string, before: string[], lockfile: VaultLockfile): void {
  for (const entry of Object.values(lockfile.files)) delete entry.sha256;
  saveVaultLockfile(projectRoot, lockfile);
  const used = new Set(Object.values(lockfile.files).map(e => toPosix(e.envelopeFile)));
  const vaultPrefix = `${ZEPHER_DIR}/${VAULT_DIR}/`;
  for (const old of before.map(toPosix)) {
    if (used.has(old) || !old.startsWith(vaultPrefix)) continue;
    try { fs.rmSync(resolveInside(projectRoot, old), { force: true }); } catch { /* An unused copy is harmless. */ }
  }
}

/** Opens what is sealed now. Throws when the password is not the one this vault uses. */
function openSealed(projectRoot: string, lockfile: VaultLockfile, passphrase: string): { opened: Map<string, Buffer>; unreadable: Set<string> } {
  const opened = new Map<string, Buffer>();
  const unreadable = new Set<string>();
  for (const [relPath, entry] of Object.entries(lockfile.files)) {
    try {
      opened.set(relPath, openEnvelope(projectRoot, relPath, entry.envelopeFile, [passphrase]));
    } catch (err) {
      // A missing or mixed-up locked copy holds nothing to lose: sealing again is the repair.
      if (err instanceof WrongPasswordError) unreadable.add(relPath);
    }
  }
  if (opened.size === 0 && unreadable.size > 0) {
    throw new VaultError('This is not the password this vault uses now. To change it, run "zepher vault reseal". Nothing was sealed.');
  }
  return { opened, unreadable };
}

export function sealVault(projectRoot: string, passphrase: string): { sealedCount: number; errors: string[] } {
  const weak = weakPassphrase(passphrase);
  if (weak) return { sealedCount: 0, errors: [weak] };
  if (!hasVault(projectRoot)) return { sealedCount: 0, errors: [] };

  let sealedCount = 0;
  const errors: string[] = [];
  try {
    withVaultLock(projectRoot, () => {
      const config = loadVaultConfig(projectRoot);
      const lockfile = loadVaultLockfile(projectRoot);
      const state = loadLocalState(projectRoot);
      const before = Object.values(lockfile.files).map(e => e.envelopeFile);
      const { opened, unreadable } = openSealed(projectRoot, lockfile, passphrase);
      const short = opened.size === 0 ? shortPassphrase(passphrase) : undefined;
      if (short) throw new VaultError(short);
      backupLegacyVault(projectRoot, lockfile);

      for (const item of config.items) {
        let fullPath: string;
        try {
          fullPath = resolveSource(projectRoot, item.path);
        } catch (err: any) {
          errors.push(`${item.path}: ${safeMessage(err)}`);
          continue;
        }
        if (!fs.existsSync(fullPath)) {
          errors.push(`Missing source file: ${item.path}`);
          continue;
        }
        const current = lockfile.files[item.path];
        const newest = opened.get(item.path);
        // Without a record on this computer, the only safe case is a file equal to the sealed one.
        if (current && state[item.path]?.sealedAt !== current.sealedAt
          && (newest ? !newest.equals(fs.readFileSync(fullPath)) : unreadable.has(item.path))) {
          errors.push(`${item.path}: the vault has a version that you have not opened here. Run "zepher vault unseal" first.`);
          continue;
        }
        try {
          const data = fs.readFileSync(fullPath);
          const envelopeFile = `${ZEPHER_DIR}/${VAULT_DIR}/${envelopeName(item.path)}.enc`;
          atomicWrite(path.join(projectRoot, envelopeFile), JSON.stringify(encryptPayload(data, passphrase, item.path), null, 2));
          const sealedAt = new Date().toISOString();
          lockfile.files[item.path] = { path: item.path, sealedAt, envelopeFile };
          state[item.path] = { sha256: sha256(data), sealedAt };
          sealedCount++;
        } catch (err: any) {
          errors.push(`Failed to seal ${item.path}: ${safeMessage(err)}`);
        }
      }
      if (sealedCount === 0) return;
      swapLockfile(projectRoot, before, lockfile);
      saveLocalState(projectRoot, state);
    });
  } catch (err: any) {
    return { sealedCount: 0, errors: [...errors, safeMessage(err)] };
  }
  return { sealedCount, errors };
}

/**
 * Changes the vault password without touching the plain files. All or nothing:
 * new copies go beside the old ones, and one swap of the lockfile makes them count.
 */
export function resealVault(
  projectRoot: string,
  oldPassphrases: string[],
  newPassphrase: string
): { resealedCount: number; errors: string[] } {
  const weak = weakPassphrase(newPassphrase) ?? shortPassphrase(newPassphrase);
  if (weak) return { resealedCount: 0, errors: [weak] };
  if (!hasVault(projectRoot)) return { resealedCount: 0, errors: ['This project has no vault.'] };
  const errors: string[] = [];
  try {
    return withVaultLock(projectRoot, () => {
      const lockfile = loadVaultLockfile(projectRoot);
      const state = loadLocalState(projectRoot);
      const before = Object.values(lockfile.files).map(e => e.envelopeFile);
      const opened = new Map<string, Buffer>();
      for (const [relPath, entry] of Object.entries(lockfile.files)) {
        try {
          opened.set(relPath, openEnvelope(projectRoot, relPath, entry.envelopeFile, oldPassphrases));
        } catch (err: any) {
          errors.push(`${relPath}: ${safeMessage(err)}`);
        }
      }
      if (errors.length > 0) return { resealedCount: 0, errors };
      backupLegacyVault(projectRoot, lockfile);
      for (const [relPath, data] of opened) {
        const entry = lockfile.files[relPath];
        const base = `${ZEPHER_DIR}/${VAULT_DIR}/${envelopeName(relPath)}`;
        const envelopeFile = toPosix(entry.envelopeFile) === `${base}.enc` ? `${base}-b.enc` : `${base}.enc`;
        atomicWrite(path.join(projectRoot, envelopeFile), JSON.stringify(encryptPayload(data, newPassphrase, relPath), null, 2));
        const sealedAt = new Date().toISOString();
        if (state[relPath]?.sealedAt === entry.sealedAt) state[relPath].sealedAt = sealedAt;
        lockfile.files[relPath] = { ...entry, sealedAt, envelopeFile };
      }
      swapLockfile(projectRoot, before, lockfile);
      saveLocalState(projectRoot, state);
      return { resealedCount: opened.size, errors };
    });
  } catch (err: any) {
    return { resealedCount: 0, errors: [safeMessage(err)] };
  }
}

export interface VaultConflict {
  path: string;
  /** Names of keys that differ; empty when the file is not an .env and differs as a whole. */
  keys: string[];
}

/** Picks a side for one key, or for a whole file when `key` is undefined. */
export type ConflictChooser = (filePath: string, key?: string) => Side | undefined;

/** A file with a conflict that `choose` does not settle is left exactly as it is. */
export function unsealVault(
  projectRoot: string,
  passphrase: string,
  choose: ConflictChooser = () => undefined
): { unsealedCount: number; errors: string[]; conflicts: VaultConflict[] } {
  const errors: string[] = [];
  const conflicts: VaultConflict[] = [];
  let unsealedCount = 0;
  if (!passphrase) return { unsealedCount, errors: ['No password given. Nothing was opened.'], conflicts };
  if (!hasVault(projectRoot)) return { unsealedCount, errors, conflicts };

  try {
    withVaultLock(projectRoot, () => {
      const lockfile = loadVaultLockfile(projectRoot);
      const state = loadLocalState(projectRoot);
      for (const [relPath, entry] of Object.entries(lockfile.files)) {
        try {
          const destPath = resolveInside(projectRoot, relPath);
          const incoming = openEnvelope(projectRoot, relPath, entry.envelopeFile, [passphrase]);
          const exists = fs.existsSync(destPath);
          const local = exists ? fs.readFileSync(destPath) : undefined;
          let result = incoming;
          if (local && !local.equals(incoming)) {
            if (relPath.endsWith('.env') || relPath.includes('.env.')) {
              const pick = (key: string): Side | undefined => choose(relPath, key);
              const { merged, conflicts: keys } = reconcileEnvFiles(local.toString('utf-8'), incoming.toString('utf-8'), pick);
              if (keys.some(key => !pick(key))) {
                conflicts.push({ path: relPath, keys });
                continue;
              }
              result = Buffer.from(merged, 'utf-8');
            } else {
              const side = choose(relPath);
              if (!side) {
                conflicts.push({ path: relPath, keys: [] });
                continue;
              }
              if (side === 'local') result = local;
            }
          }
          if (!local || !local.equals(result)) {
            if (fs.lstatSync(destPath, { throwIfNoEntry: false })?.isSymbolicLink()) {
              throw new VaultError('it is a link to another file. Open the vault where the real file is.');
            }
            atomicWrite(destPath, result, 0o600);
          }
          fs.chmodSync(destPath, 0o600); // Does nothing on drives without file permissions.
          state[relPath] = { sha256: sha256(incoming), sealedAt: entry.sealedAt };
          unsealedCount++;
        } catch (err: any) {
          errors.push(`Failed to unseal ${relPath}: ${safeMessage(err)}`);
        }
      }
      saveLocalState(projectRoot, state);
    });
  } catch (err: any) {
    errors.push(safeMessage(err));
  }
  return { unsealedCount, errors, conflicts };
}

// --- Pre-Commit Dirty Shield ---

export function checkVaultDirtyStatus(projectRoot: string): { isDirty: boolean; dirtyFiles: string[] } {
  const dirtyFiles = getVaultItemStatuses(projectRoot).filter(i => i.fileExists && i.state !== 'sync').map(i => i.path);
  return { isDirty: dirtyFiles.length > 0, dirtyFiles };
}

// --- Read-only status ---

export type VaultItemState = 'sealed' | 'unsealed' | 'dirty' | 'sync';

export interface VaultItemStatus {
  path: string;
  type: VaultFileType;
  state: VaultItemState;
  fileExists: boolean;
  sealedAt?: string;
}

export function getVaultItemStatuses(projectRoot: string): VaultItemStatus[] {
  const lockfile = loadVaultLockfile(projectRoot);
  const local = loadLocalState(projectRoot);
  return loadVaultConfig(projectRoot).items.map((item) => {
    const fullPath = path.join(projectRoot, item.path);
    // Directories and globs are not regular files, so they count as not on disk.
    const fileExists = fs.existsSync(fullPath) && fs.statSync(fullPath).isFile();
    const entry = lockfile.files[item.path];
    let state: VaultItemState;
    if (!entry) {
      state = 'unsealed';
    } else if (!fileExists) {
      // Plaintext gone: only sealed if the encrypted envelope still exists.
      state = fs.existsSync(path.join(projectRoot, entry.envelopeFile)) ? 'sealed' : 'unsealed';
    } else {
      // Old vaults carry the fingerprint in the shared list; new ones keep it on this computer only.
      const known = local[item.path]?.sealedAt === entry.sealedAt ? local[item.path].sha256 : entry.sha256;
      state = sha256(fs.readFileSync(fullPath)) === known ? 'sync' : 'dirty';
    }
    return { path: item.path, type: item.type, state, fileExists, sealedAt: entry?.sealedAt };
  });
}
