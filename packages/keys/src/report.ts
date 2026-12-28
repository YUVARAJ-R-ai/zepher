import fs from 'fs';
import path from 'path';
import { toKeyError, KeyErrorCode } from './errors.js';
import { getHolder, HolderName } from './holder.js';
import { isProjectId, keysDir, readConfig, readStore, Store, storeIds } from './store.js';
import { findProjectRoot } from './project.js';

// Everything here ends up on screens and in agents: names, dates and places only.

export interface Problem {
  code: KeyErrorCode;
  message: string;
  scope: 'global' | 'project';
  projectId: string | null;
}

export interface KeyInfo {
  name: string;
  scope: 'global' | 'project';
  projectId: string | null;
  project: string | null;
  addedAt: string;
  changedAt: string;
  ageDays: number;
  agents: string[];
}

export interface KeyList {
  keys: KeyInfo[];
  projects: { id: string; name: string; folders: string[] }[];
  problems: Problem[];
}

const OLD_DAYS = 90;

/** One unreadable store becomes a problem in the list; the others are still read. */
function readAll(): { stores: Store[]; problems: Problem[] } {
  const stores: Store[] = [];
  const problems: Problem[] = [];
  for (const id of storeIds()) {
    try {
      const store = readStore(id);
      if (store) stores.push(store);
    } catch (err) {
      const { code, message } = toKeyError(err);
      problems.push({ code, message, scope: id === 'global' ? 'global' : 'project', projectId: id === 'global' ? null : id });
    }
  }
  return { stores, problems };
}

export function listKeys(): KeyList {
  readConfig(); // A settings file from a newer Zepher means: do not guess, stop.
  const { stores, problems } = readAll();
  const keys = stores.flatMap(store => Object.entries(store.keys).map(([name, key]): KeyInfo => ({
    name,
    scope: store.id === 'global' ? 'global' : 'project',
    projectId: store.id === 'global' ? null : store.id,
    project: store.id === 'global' ? null : store.name,
    addedAt: key.addedAt,
    changedAt: key.changedAt,
    ageDays: Math.max(0, Math.floor((Date.now() - Date.parse(key.changedAt)) / 86_400_000)),
    agents: key.agents
  })));
  const projects = stores.filter(s => isProjectId(s.id)).map(({ id, name, folders }) => ({ id, name, folders }));
  return { keys, projects, problems };
}

export type LockState = 'not_set_up' | 'unlocked' | 'locked' | 'main_key_missing' | 'keyring_unavailable';

export interface KeyStatus {
  state: LockState;
  holder: HolderName | null;
  counts: { global: number; project: number };
  backup: { madeAt: string | null; outOfDate: boolean };
  plainKeys: { projectId: string | null; project: string; file: string; count: number }[];
  oldKeys: { name: string; scope: 'global' | 'project'; projectId: string | null; ageDays: number }[];
  oldAfterDays: number;
  vaults: { projectId: string | null; project: string; folder: string; outOfDate: string[]; problem: string | null }[];
  problems: Problem[];
}

/** Counts entries in .env files that look like real keys. The values never leave this function. */
async function plainKeysIn(folder: string): Promise<{ file: string; count: number }[]> {
  const { parseEnvEntries } = await import('@zepher/core/dist/env-file.js');
  const { containsSecret } = await import('@zepher/memory/dist/secrets.js');
  const files = fs.readdirSync(folder).filter(f => /^\.env(\..+)?$/.test(f) && !/\.(example|sample|template|dist)$/.test(f));
  return files.flatMap(f => {
    const file = path.join(folder, f);
    if (!fs.statSync(file).isFile()) return [];
    const count = parseEnvEntries(fs.readFileSync(file, 'utf-8'))
      .filter(e => /\w/.test(e.raw) && (/(KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL)/i.test(e.key) || containsSecret(e.raw))).length;
    return count > 0 ? [{ file, count }] : [];
  });
}

async function outdatedVault(folder: string): Promise<{ outOfDate: string[]; problem: string | null } | undefined> {
  if (!fs.existsSync(path.join(folder, '.zepher', 'vault.yaml'))) return undefined;
  const { getVaultItemStatuses } = await import('@zepher/core/dist/vault.js');
  try {
    const outOfDate = getVaultItemStatuses(folder).filter(i => i.state === 'dirty' || (i.state === 'unsealed' && i.fileExists)).map(i => i.path);
    return { outOfDate, problem: null };
  } catch {
    return { outOfDate: [], problem: 'This vault is damaged or was made by a newer Zepher.' };
  }
}

/** Looks at the folders of known projects, plus the project around `from`. */
export async function getStatus(from: string): Promise<KeyStatus> {
  const config = readConfig();
  let state: LockState = 'not_set_up';
  const { keys, projects, problems } = listKeys();
  if (config) {
    try {
      const holder = getHolder(config.holder, keysDir());
      state = holder.locked() ? 'locked' : holder.get(config.recipient) ? 'unlocked' : 'main_key_missing';
    } catch (err) {
      const { code, message } = toKeyError(err);
      state = 'keyring_unavailable';
      problems.push({ code, message, scope: 'global', projectId: null });
    }
  }
  const status: KeyStatus = {
    state,
    holder: config?.holder ?? null,
    counts: { global: keys.filter(k => k.scope === 'global').length, project: keys.filter(k => k.scope === 'project').length },
    backup: {
      madeAt: config?.backupAt ?? null,
      outOfDate: keys.some(k => !config?.backupAt || k.changedAt > config.backupAt)
    },
    plainKeys: [],
    oldKeys: keys.filter(k => k.ageDays >= OLD_DAYS).map(({ name, scope, projectId, ageDays }) => ({ name, scope, projectId, ageDays })),
    oldAfterDays: OLD_DAYS,
    vaults: [],
    problems
  };
  const folders = projects.flatMap(p => p.folders.map(folder => ({ folder, project: p.name, projectId: p.id as string | null })));
  const here = findProjectRoot(from);
  if (here && !folders.some(f => f.folder === here)) folders.push({ folder: here, project: path.basename(here), projectId: null });
  for (const { folder, project, projectId } of folders) {
    try {
      status.plainKeys.push(...(await plainKeysIn(folder)).map(f => ({ projectId, project, ...f })));
      const vault = await outdatedVault(folder);
      if (vault && (vault.problem || vault.outOfDate.length > 0)) status.vaults.push({ projectId, project, folder, ...vault });
    } catch { /* Folder moved or its drive is not connected. */ }
  }
  return status;
}
