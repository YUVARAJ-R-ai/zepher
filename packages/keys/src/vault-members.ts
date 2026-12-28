import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { acquireLock, atomicWrite } from '@zepher/core/dist/atomic.js';
import { requirePerson } from './agents.js';
import { Cipher, loadCipher } from './cipher.js';
import { KeyError } from './errors.js';
import { readIdentity } from './manage.js';
import { findProjectRoot } from './project.js';
import { requireConfig } from './store.js';

// The vault keeps its own format and gets a long random password. That password is
// locked with age for every member, so removing one person needs nothing from the others.

export interface Member {
  name: string;
  publicKey: string;
  addedAt: string;
}

interface Access {
  version: 1;
  members: Member[];
  /** The vault password, locked for all members. */
  locked: string;
  /** Only while the vault is being re-locked: the password it had before. */
  previous?: string;
}

// Loaded on demand: it brings a YAML reader that the other key commands do not need.
const loadVault = (): Promise<typeof import('@zepher/core/dist/vault.js')> => import('@zepher/core/dist/vault.js');
const accessFile = (root: string): string => path.join(root, '.zepher', 'vault-access.json');
const newPassword = (): string => crypto.randomBytes(32).toString('base64');

function readAccess(root: string): Access | undefined {
  const file = accessFile(root);
  if (!fs.existsSync(file)) return undefined;
  let access: any;
  try { access = JSON.parse(fs.readFileSync(file, 'utf-8')); } catch { /* Reported below. */ }
  if (access?.version > 1) throw new KeyError('newer_version', 'The member list of this vault was made by a newer Zepher. Update Zepher.');
  if (access?.version !== 1 || typeof access.locked !== 'string' || !Array.isArray(access.members)) {
    throw new KeyError('damaged', 'The member list of this vault is damaged. Bring it back with: git checkout .zepher/vault-access.json');
  }
  return access;
}

const save = (root: string, access: Access): void => atomicWrite(accessFile(root), JSON.stringify(access, null, 2) + '\n');

const lockFor = (cipher: Cipher, password: string, members: Member[]): Promise<string> => cipher.lock(password, members.map(m => m.publicKey));

async function open(cipher: Cipher, locked: string): Promise<string> {
  const identity = await readIdentity(requireConfig(), cipher);
  try {
    return await cipher.open(locked, identity);
  } catch {
    throw new KeyError('not_allowed', 'Your key does not open this vault. Send the output of "zepher key id" to a member and ask them to add you.');
  }
}

async function withAccessLock<T>(root: string, work: () => Promise<T>): Promise<T> {
  (await loadVault()).ensureGitIgnored(root, '.zepher/local/');
  const lock = acquireLock(path.join(root, '.zepher', 'local', 'vault-members.lock'));
  try {
    return await work();
  } finally {
    lock.release();
  }
}

/** Re-locks the vault with a new password. If it is stopped halfway, `previous` lets the next command finish. */
async function changePassword(root: string, next: Access, passwords: string[], password: string, before?: Access): Promise<void> {
  save(root, next);
  const { errors } = (await loadVault()).resealVault(root, passwords, password);
  if (errors.length > 0) {
    if (before) save(root, before);
    else fs.rmSync(accessFile(root), { force: true });
    throw new KeyError('damaged', `The vault was left as it was. ${errors.join(' ')}`);
  }
  const { previous: _done, ...clean } = next;
  save(root, clean);
}

/** Opens the password; first finishes a member change that was cut off. Call while holding the lock. */
async function currentPassword(root: string, cipher: Cipher, access: Access): Promise<string> {
  const password = await open(cipher, access.locked);
  if (access.previous) await changePassword(root, access, [password, await open(cipher, access.previous)], password, access);
  return password;
}

/** Your public key: lets others lock things for you. Safe to share. */
export async function publicKey(): Promise<string> {
  return requireConfig().recipient;
}

export const listMembers = (root: string): Member[] => readAccess(root)?.members ?? [];

/** For sealing and unsealing. Throws when you are not a member. */
export async function openVaultPassword(root: string): Promise<string> {
  const cipher = await loadCipher();
  return withAccessLock(root, async () => {
    const access = readAccess(root);
    if (!access) throw new KeyError('not_found', 'This vault has no members.');
    return currentPassword(root, cipher, access);
  });
}

function checkMember(name: string, key?: string): void {
  // The key is not repeated: someone may paste their secret one here.
  if (key !== undefined && !/^age1[02-9ac-hj-np-z]{58}$/.test(key)) {
    throw new KeyError('usage', 'That is not a public key. The person gets theirs with "zepher key id"; it starts with age1. Never share one starting with AGE-SECRET-KEY.');
  }
  if (!/^[\w.@-]{1,60}$/.test(name)) throw new KeyError('usage', 'Member names use letters, digits and . _ - @ only.');
}

export async function addMember(
  root: string,
  member: { name: string; publicKey: string },
  opts: { me: string; currentPassword?: string }
): Promise<Member[]> {
  requirePerson('decide who opens a vault');
  checkMember(member.name, member.publicKey);
  checkMember(opts.me);
  const own = requireConfig().recipient;
  const cipher = await loadCipher();
  const addedAt = new Date().toISOString();
  const { getVaultConfigPath } = await loadVault();
  if (findProjectRoot(root) === undefined || !fs.existsSync(getVaultConfigPath(root))) {
    throw new KeyError('not_found', 'There is no vault in this folder.');
  }
  return withAccessLock(root, async () => {
    const access = readAccess(root);
    const members = access?.members ?? [{ name: opts.me, publicKey: own, addedAt }];
    if (members.some(m => m.name === member.name || m.publicKey === member.publicKey)) {
      throw new KeyError('already_exists', 'That name or public key is already in the list. Nothing was changed.');
    }
    const all = [...members, { ...member, addedAt }];
    if (access) {
      const password = await currentPassword(root, cipher, access);
      save(root, { version: 1, members: all, locked: await lockFor(cipher, password, all) });
      return all;
    }
    const old = opts.currentPassword ?? '';
    const password = newPassword();
    await readIdentity(requireConfig(), cipher); // Prove you can open it again before the password changes.
    const next: Access = { version: 1, members: all, locked: await lockFor(cipher, password, all), previous: await lockFor(cipher, old, all.slice(0, 1)) };
    await changePassword(root, next, [old], password);
    return all;
  });
}

export async function removeMember(root: string, name: string): Promise<Member[]> {
  requirePerson('decide who opens a vault');
  const own = requireConfig().recipient;
  const cipher = await loadCipher();
  return withAccessLock(root, async () => {
    const access = readAccess(root);
    const gone = access?.members.find(m => m.name === name);
    if (!access || !gone) throw new KeyError('not_found', 'No member with that name. See: zepher vault member list');
    if (gone.publicKey === own) throw new KeyError('usage', 'You cannot remove yourself. Ask another member to do it.');
    const old = await currentPassword(root, cipher, access);
    const members = access.members.filter(m => m !== gone);
    const password = newPassword();
    const { previous: _done, ...before } = access;
    await changePassword(root, { version: 1, members, locked: await lockFor(cipher, password, members), previous: await lockFor(cipher, old, members) }, [old], password, before);
    return members;
  });
}
