import crypto from 'crypto';
import type { Lock } from '@zepher/core/dist/atomic.js';
import { Cipher, loadCipher } from './cipher.js';
import { KeyError } from './errors.js';
import { getHolder } from './holder.js';
import { findProject, Project, writeProjectId, readProjectId } from './project.js';
import { agentMayUse } from './agents.js';
import {
  Config, FORMAT_VERSION, keysDir, readStore, requireConfig, saveJson, Store, storePath, withKeysLock
} from './store.js';
import path from 'path';

/** Where a key lives: everywhere, the project around a folder, or a project picked by ID. */
export type Scope = { global: true } | { folder: string } | { projectId: string };

const MAX_VALUE = 100_000; // Linux refuses a single environment entry above 128 KB.

export function checkName(name: string | undefined): string {
  // The bad text is not repeated: people paste the key itself here by mistake.
  if (!name || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name)) {
    throw new KeyError('usage', 'Key names use letters, digits and _ only, like OPENAI_API_KEY. If you typed the key itself, it is now in your shell history: replace that key.');
  }
  return name;
}

function checkValue(name: string, value: string): void {
  if (!value.trim()) throw new KeyError('usage', `No value was given for ${name}. Nothing was saved.`);
  if (value.includes('\0') || Buffer.byteLength(value) > MAX_VALUE) {
    throw new KeyError('usage', `The value for ${name} is too long or is not text. Nothing was saved.`);
  }
}

/** Reads the main key. Never falls back to another place. */
export async function readIdentity(config: Config, cipher: Cipher): Promise<string> {
  const holder = getHolder(config.holder, keysDir());
  if (holder.locked()) throw new KeyError('locked', 'Your login keyring is locked. Unlock it and try again.');
  const identity = holder.get(config.recipient);
  if (!identity) {
    throw new KeyError('not_found', 'The main key is missing from this computer. Bring it back with: zepher key restore <backup file>');
  }
  let recipient: string | undefined;
  try { recipient = await cipher.recipientOf(identity); } catch { /* Not a main key at all. */ }
  if (recipient !== config.recipient) {
    throw new KeyError('damaged', 'The main key on this computer does not match your keys. Bring it back with: zepher key restore <backup file>');
  }
  return identity;
}

async function openKey(cipher: Cipher, identity: string, store: Store, name: string): Promise<string> {
  let payload: any;
  try {
    payload = JSON.parse(await cipher.open(store.keys[name].locked, identity));
  } catch { /* Reported below. */ }
  if (payload?.name !== name || payload?.scope !== store.id || typeof payload?.value !== 'string' || !payload.value) {
    throw new KeyError('damaged', `The key ${name} cannot be read. Run "zepher key replace ${name}" to set it again, or restore a backup.`);
  }
  return payload.value;
}

const emptyStore = (id: string, name: string, folders: string[]): Store =>
  ({ version: FORMAT_VERSION, id, name, folders, keys: {} });

/** Finds the store of a scope; for a folder without one, prepares a new project. */
function locate(scope: Scope): { store: Store; root?: string } {
  if ('global' in scope) return { store: readStore('global') ?? emptyStore('global', 'global', []) };
  if ('projectId' in scope) {
    const store = scope.projectId === 'global' ? undefined : readStore(scope.projectId);
    if (!store) throw new KeyError('not_found', 'There is no project with that ID here. See "zepher key list --json".');
    return { store };
  }
  const project = findProject(scope.folder);
  if (!project) throw new KeyError('usage', 'You are not inside a project. Go to its folder, or add --global.');
  const id = project.id ?? crypto.randomBytes(16).toString('hex');
  return { store: project.store ?? emptyStore(id, path.basename(project.root), [project.root]), root: project.root };
}

function saveStore(store: Store, lock: Lock, check: (saved: Store) => unknown = () => undefined): Promise<void> {
  return saveJson(storePath(store.id), store, lock, async tmp => {
    const saved = readStore(store.id, tmp);
    if (!saved) throw new KeyError('unexpected', 'The new file could not be read back. Nothing was changed.');
    await check(saved);
  });
}

export interface PutResult {
  saved: string[];
  unchanged: string[];
}

/**
 * Adds or replaces keys, all or nothing. Before the swap, every new entry is
 * opened again from disk and compared with what was asked for.
 */
export async function putKeys(
  scope: Scope,
  values: Map<string, string>,
  mode: 'add' | 'replace' | 'add-or-replace',
  agents: string[] = []
): Promise<PutResult> {
  for (const [name, value] of values) {
    checkName(name);
    checkValue(name, value);
  }
  const config = requireConfig();
  const cipher = await loadCipher();
  const identity = await readIdentity(config, cipher);
  return withKeysLock(async lock => {
    const { store, root } = locate(scope);
    const has = (n: string): boolean => Object.hasOwn(store.keys, n);
    const unchanged: string[] = [];
    if (mode === 'add') {
      const clash: string[] = [];
      for (const name of [...values.keys()].filter(has)) {
        const same = await openKey(cipher, identity, store, name).then(v => v === values.get(name), () => false);
        (same ? unchanged : clash).push(name);
      }
      if (clash.length > 0) throw new KeyError('already_exists', `Already saved with another value: ${clash.join(', ')}. Use replace to change it. Nothing was saved.`);
    } else if (mode === 'replace') {
      const missing = [...values.keys()].filter(n => !has(n));
      if (missing.length > 0) throw new KeyError('not_found', `No such key here: ${missing.join(', ')}. Use add for a new one.`);
    }
    const saved = [...values.keys()].filter(n => !unchanged.includes(n));
    const now = new Date().toISOString();
    for (const name of saved) {
      const old = has(name) ? store.keys[name] : undefined;
      store.keys[name] = {
        locked: await cipher.lock(JSON.stringify({ name, scope: store.id, value: values.get(name) }), [config.recipient]),
        addedAt: old?.addedAt ?? now,
        changedAt: now,
        agents: old?.agents ?? agents
      };
    }
    if (saved.length > 0) {
      await saveStore(store, lock, async onDisk => {
        for (const name of saved) {
          if (await openKey(cipher, identity, onDisk, name) !== values.get(name)) {
            throw new KeyError('unexpected', `${name} did not read back correctly. Nothing was changed.`);
          }
        }
      });
    }
    if (root && readProjectId(root) === undefined) writeProjectId(root, store.id);
    return { saved, unchanged };
  });
}

function editKey(scope: Scope, name: string, edit: (store: Store) => void): Promise<void> {
  checkName(name);
  requireConfig();
  return withKeysLock(async lock => {
    const { store } = locate(scope);
    if (!Object.hasOwn(store.keys, name)) throw new KeyError('not_found', `No such key here: ${name}. See "zepher key list".`);
    edit(store);
    await saveStore(store, lock);
  });
}

export const removeKey = (scope: Scope, name: string): Promise<void> => editKey(scope, name, store => { delete store.keys[name]; });

export const setAgents = (scope: Scope, name: string, agents: string[]): Promise<void> =>
  editKey(scope, name, store => { store.keys[name].agents = agents; });

/** Lets the project folder around `from` use the keys its ID file points to. */
export async function approveFolder(from: string): Promise<string> {
  requireConfig();
  return withKeysLock(async lock => {
    const project = findProject(from, false);
    if (!project?.store) throw new KeyError('not_found', 'There are no saved keys for this folder, so there is nothing to approve.');
    if (!project.store.folders.includes(project.root)) {
      project.store.folders.push(project.root);
      await saveStore(project.store, lock);
    }
    return project.store.name;
  });
}

export interface ResolveOptions {
  folder: string;
  /** Without names, all keys of the project are used. Global keys are only used when named. */
  names?: string[];
  agent?: string;
  globalOnly?: boolean;
}

/** Returns every asked key or throws. For `zepher run` only: nothing else may hand out values. */
export async function resolveValues(opts: ResolveOptions): Promise<Record<string, string>> {
  const config = requireConfig();
  opts.names?.forEach(checkName);
  const project: Project | undefined = opts.globalOnly ? undefined : findProject(opts.folder);
  const own = project?.store;
  const names = opts.names ?? Object.keys(own?.keys ?? {});
  if (names.length === 0) {
    throw new KeyError('usage', 'This folder has no keys of its own, so say which ones to use: zepher run --keys NAME,OTHER -- <command>');
  }
  const shared = names.every(n => own && Object.hasOwn(own.keys, n)) ? undefined : readStore('global');
  const found = names.map(name => ({ name, store: [own, shared].find(s => s && Object.hasOwn(s.keys, name)) }));
  const missing = found.filter(f => !f.store).map(f => f.name);
  if (missing.length > 0) {
    throw new KeyError('not_found', `Missing key: ${missing.join(', ')}. Add it with: zepher key add ${missing[0]}. The program was not started.`);
  }
  const { agent } = opts;
  if (agent !== undefined) {
    const refused = found.filter(f => !agentMayUse(f.store!.keys[f.name].agents, agent)).map(f => f.name);
    if (refused.length > 0) {
      throw new KeyError('not_allowed', `The agent may not use: ${refused.join(', ')}. You can allow it with: zepher key allow ${refused[0]} --agents <agent>. The program was not started.`);
    }
  }
  const cipher = await loadCipher();
  const identity = await readIdentity(config, cipher);
  const values: Record<string, string> = {};
  for (const { name, store } of found) values[name] = await openKey(cipher, identity, store!, name);
  return values;
}
