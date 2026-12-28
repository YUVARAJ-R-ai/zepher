import fs from 'fs';
import os from 'os';
import path from 'path';
import { atomicWrite } from '@zepher/core/dist/atomic.js';
import { KeyError } from './errors.js';
import { isProjectId, readStore, storeIds, Store } from './store.js';

const real = (p: string): string => {
  try { return fs.realpathSync(p); } catch { return path.resolve(p); }
};

export const idFile = (root: string): string => path.join(root, '.zepher', 'keys.json');

/** Nearest folder that holds .zepher or .git. The home folder never counts: its .zepher is the global one. */
export function findProjectRoot(from: string): string | undefined {
  const home = real(os.homedir());
  for (let dir = real(from); ; dir = path.dirname(dir)) {
    if (dir === home) return undefined;
    if (fs.existsSync(path.join(dir, '.zepher')) || fs.existsSync(path.join(dir, '.git'))) return dir;
    if (path.dirname(dir) === dir) return undefined;
  }
}

export function readProjectId(root: string): string | undefined {
  const file = idFile(root);
  if (!fs.existsSync(file)) return undefined;
  let parsed: any;
  try { parsed = JSON.parse(fs.readFileSync(file, 'utf-8')); } catch { /* Reported below. */ }
  if (parsed?.version > 1) throw new KeyError('newer_version', `${file} was made by a newer Zepher. Update Zepher.`);
  if (!isProjectId(parsed?.projectId)) {
    throw new KeyError('damaged', `${file} is damaged. Bring it back from git, or delete it if this folder is already approved.`);
  }
  return parsed.projectId;
}

export function writeProjectId(root: string, projectId: string): void {
  atomicWrite(idFile(root), JSON.stringify({ version: 1, projectId }, null, 2) + '\n');
}

/** Removes the ID file if it is ours, and .zepher if nothing else is in it. */
export function removeProjectId(root: string, projectId: string): void {
  try {
    if (readProjectId(root) !== projectId) return;
    fs.rmSync(idFile(root));
    fs.rmdirSync(path.join(root, '.zepher'));
  } catch { /* Folder gone, damaged, or .zepher still in use. */ }
}

export interface Project {
  root: string;
  id?: string;
  store?: Store;
}

/** The project around `from`, or undefined. Throws not_allowed when its ID is known but this folder was never approved. */
export function findProject(from: string, checkApproval: boolean = true): Project | undefined {
  const root = findProjectRoot(from);
  if (!root) return undefined;
  let id = readProjectId(root);
  if (!id) {
    // The ID file may be lost, or a crash came before it was written: look the folder up instead.
    id = storeIds().filter(isProjectId).find(candidate => {
      try { return readStore(candidate)?.folders.includes(root); } catch { return false; }
    });
  }
  if (!id) return { root };
  const store = readStore(id);
  if (checkApproval && store && !store.folders.includes(root)) {
    throw new KeyError('not_allowed', `This folder uses the ID of project "${store.name}", but you have not approved it. If it is yours, run here: zepher key approve`);
  }
  return { root, id, store };
}
