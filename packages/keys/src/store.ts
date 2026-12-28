import fs from 'fs';
import os from 'os';
import path from 'path';
import { acquireLock, stageFile, Lock } from '@zepher/core/dist/atomic.js';
import { KeyError } from './errors.js';
import type { HolderName } from './holder.js';

export const FORMAT_VERSION = 1;

export interface StoredKey {
  /** Locked text holding { name, scope, value }, so an entry cannot be passed off as another one. */
  locked: string;
  addedAt: string;
  changedAt: string;
  /** Agents that may use it. Empty: only the person. ["all"]: every agent. */
  agents: string[];
}

export interface Store {
  version: number;
  /** "global" or the project ID. */
  id: string;
  name: string;
  /** Folders allowed to use this store. */
  folders: string[];
  keys: Record<string, StoredKey>;
}

export interface Config {
  version: number;
  recipient: string;
  holder: HolderName;
  createdAt: string;
  backupAt?: string;
}

export const keysDir = (): string => path.join(os.homedir(), '.zepher', 'keys');
export const configPath = (): string => path.join(keysDir(), 'config.json');
export const projectsDir = (): string => path.join(keysDir(), 'projects');
export const isProjectId = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id);

export function storePath(id: string): string {
  if (id === 'global') return path.join(keysDir(), 'global.json');
  if (!isProjectId(id)) throw new KeyError('usage', 'That is not a project ID. See "zepher key list --json".');
  return path.join(projectsDir(), `${id}.json`);
}

/** Undefined when the file is missing. A damaged or newer file is always an error, never "empty". */
function readJson(file: string, what: string, valid: (v: any) => boolean): any {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf-8');
  } catch (err: any) {
    if (err.code === 'ENOENT') return undefined;
    throw err;
  }
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch { /* Reported below, without the text. */ }
  if (typeof parsed?.version === 'number' && parsed.version > FORMAT_VERSION) {
    throw new KeyError('newer_version', `${what} was made by a newer Zepher. Update Zepher. Nothing was changed.`);
  }
  if (parsed?.version !== FORMAT_VERSION || !valid(parsed)) {
    throw new KeyError('damaged', `${what} is damaged. Nothing was changed. Run "zepher key repair" to go back to the last good copy.`);
  }
  return parsed;
}

const isObject = (v: unknown): boolean => typeof v === 'object' && v !== null && !Array.isArray(v);

export function readConfig(file: string = configPath()): Config | undefined {
  return readJson(file, 'The key manager settings file', v => typeof v.recipient === 'string' && typeof v.holder === 'string');
}

export function requireConfig(): Config {
  const config = readConfig();
  if (!config) throw new KeyError('not_set_up', 'The key manager is not set up yet. Run: zepher key setup');
  return config;
}

export function readStore(id: string, file: string = storePath(id)): Store | undefined {
  return readJson(file, id === 'global' ? 'The global key store' : `The key store of project ${id}`, v =>
    v.id === id && Array.isArray(v.folders) && isObject(v.keys) &&
    Object.values(v.keys).every((k: any) => isObject(k) && typeof k.locked === 'string' && Array.isArray(k.agents)));
}

export function storeIds(): string[] {
  let files: string[] = [];
  try {
    files = fs.readdirSync(projectsDir());
  } catch { /* No projects yet. */ }
  const ids = files.filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)).filter(isProjectId);
  return ['global', ...ids.sort()];
}

/** Writes beside the old file, runs `check` on what really reached the disk, then swaps it in and keeps the old one. */
export async function saveJson(file: string, value: unknown, lock: Lock, check: (tmp: string) => unknown): Promise<void> {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const staged = stageFile(file, JSON.stringify(value, null, 2) + '\n', 0o600);
  try {
    await check(staged.tmp);
    lock.assertHeld();
  } catch (err) {
    staged.discard();
    throw err;
  }
  staged.commit(true);
}

/** One writer at a time across all programs. Do not nest, and do not start two at once inside one program. */
export async function withKeysLock<T>(work: (lock: Lock) => Promise<T>): Promise<T> {
  fs.mkdirSync(keysDir(), { recursive: true, mode: 0o700 });
  const lock = acquireLock(path.join(keysDir(), 'write.lock'));
  try {
    return await work(lock);
  } finally {
    lock.release();
  }
}
