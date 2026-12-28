import fs from 'fs';
import path from 'path';
import { stageFile, Lock } from '@zepher/core/dist/atomic.js';
import { loadCipher } from './cipher.js';
import { KeyError, toKeyError } from './errors.js';
import { getHolder, HolderName, KeyHolder, pickHolder } from './holder.js';
import { readIdentity } from './manage.js';
import { removeProjectId } from './project.js';
import {
  Config, configPath, FORMAT_VERSION, isProjectId, keysDir, readConfig, readStore, requireConfig, saveJson, Store, storeIds, storePath, withKeysLock
} from './store.js';

const saveConfig = (config: Config, lock: Lock): Promise<void> => saveJson(configPath(), config, lock, tmp => readConfig(tmp));

/** Saves the main key and proves it can be read back before anything depends on it. */
function keep(holder: KeyHolder, recipient: string, identity: string): void {
  holder.set(recipient, identity);
  if (holder.get(recipient) !== identity) {
    throw new KeyError('keyring_unavailable', 'The main key could not be saved safely. Nothing was set up. Try again with --no-keyring.');
  }
}

export async function setup(opts: { keyring: boolean }): Promise<{ created: boolean; holder: HolderName }> {
  const cipher = await loadCipher();
  const existing = readConfig();
  if (existing) {
    await readIdentity(existing, cipher); // Never makes a second main key: the old keys would be lost.
    return { created: false, holder: existing.holder };
  }
  return withKeysLock(async lock => {
    const raced = readConfig();
    if (raced) return { created: false, holder: raced.holder };
    if (storeIds().some(id => fs.existsSync(storePath(id)))) {
      throw new KeyError('damaged', 'Your keys are here but the settings file is gone. Run "zepher key repair", or restore a backup.');
    }
    const holder = pickHolder(keysDir(), opts.keyring);
    const identity = await cipher.newIdentity();
    const recipient = await cipher.recipientOf(identity);
    keep(holder, recipient, identity);
    await saveConfig({ version: FORMAT_VERSION, recipient, holder: holder.name, createdAt: new Date().toISOString() }, lock);
    return { created: true, holder: holder.name };
  });
}

interface Backup {
  format: 'zepher-key-backup';
  version: number;
  createdAt: string;
  identity: string;
  recipient: string;
  stores: Store[];
}

/** Writes one password-locked file with the main key and all keys. Returns stores that were too damaged to include. */
export async function backup(file: string, password: string): Promise<{ file: string; skipped: string[] }> {
  if (password.trim().length < 8) throw new KeyError('usage', 'The backup password needs at least 8 characters. No backup was made.');
  const target = path.resolve(file);
  if (fs.existsSync(target)) throw new KeyError('already_exists', `${target} already exists. Choose another name. No backup was made.`);
  if (!fs.existsSync(path.dirname(target))) throw new KeyError('not_found', `The folder ${path.dirname(target)} does not exist. No backup was made.`);
  const cipher = await loadCipher();
  return withKeysLock(async lock => {
    const config = requireConfig();
    const identity = await readIdentity(config, cipher);
    const skipped: string[] = [];
    const stores: Store[] = [];
    for (const id of storeIds()) {
      try {
        const store = readStore(id);
        if (store) stores.push(store);
      } catch {
        skipped.push(id);
      }
    }
    const createdAt = new Date().toISOString();
    const content: Backup = { format: 'zepher-key-backup', version: FORMAT_VERSION, createdAt, identity, recipient: config.recipient, stores };
    const text = JSON.stringify(content);
    const staged = stageFile(target, await cipher.lockWithPassword(text, password), 0o600);
    try {
      if (await cipher.openWithPassword(fs.readFileSync(staged.tmp, 'utf-8'), password) !== text) throw new Error();
    } catch {
      staged.discard();
      throw new KeyError('unexpected', 'The backup did not open again, so it was thrown away. Try again.');
    }
    staged.commit();
    await saveConfig({ ...config, backupAt: createdAt }, lock);
    return { file: target, skipped };
  });
}

const stamp = (): string => new Date().toISOString().replace(/[:.]/g, '-');

function isDamaged(read: () => unknown): boolean {
  try {
    read();
    return false;
  } catch (err) {
    if (toKeyError(err).code === 'damaged') return true;
    throw err; // Newer version or unreadable disk: hands off.
  }
}

/** Brings back what is missing or damaged. Never overwrites a store that still works. */
export async function restore(file: string, password: string, opts: { keyring: boolean }): Promise<{ restored: string[]; kept: string[] }> {
  const cipher = await loadCipher();
  if (!fs.existsSync(file)) throw new KeyError('not_found', 'That backup file does not exist.');
  let data: Backup;
  try {
    data = JSON.parse(await cipher.openWithPassword(fs.readFileSync(file, 'utf-8'), password));
  } catch {
    throw new KeyError('wrong_password', 'The backup did not open: the password is wrong or the file is damaged. Nothing was changed.');
  }
  if (data.version > FORMAT_VERSION) throw new KeyError('newer_version', 'This backup was made by a newer Zepher. Update Zepher.');
  if (data.format !== 'zepher-key-backup' || !Array.isArray(data.stores)) throw new KeyError('damaged', 'This is not a Zepher key backup.');

  return withKeysLock(async lock => {
    const config = isDamaged(readConfig) ? undefined : readConfig();
    if (config && config.recipient !== data.recipient) {
      throw new KeyError('already_exists', 'This computer already has other keys. Back them up and run "zepher key uninstall" first. Nothing was changed.');
    }
    let holder: KeyHolder | undefined;
    try {
      const current = config && getHolder(config.holder, keysDir());
      if (current && !current.locked()) holder = current;
    } catch { /* That place is gone: pick a new one. */ }
    holder ??= pickHolder(keysDir(), opts.keyring);
    keep(holder, data.recipient, data.identity);

    const restored: string[] = [];
    const kept: string[] = [];
    for (const store of data.stores) {
      const target = storePath(store.id);
      const damaged = isDamaged(() => readStore(store.id));
      if (!damaged && fs.existsSync(target)) {
        kept.push(store.name);
        continue;
      }
      if (damaged) fs.renameSync(target, `${target}.damaged-${stamp()}`);
      await saveJson(target, store, lock, tmp => readStore(store.id, tmp));
      restored.push(store.name);
    }
    if (!config || config.holder !== holder.name) {
      const base = config ?? { version: FORMAT_VERSION, recipient: data.recipient, createdAt: data.createdAt, backupAt: data.createdAt };
      if (!config) fs.rmSync(configPath(), { force: true });
      await saveConfig({ ...base, holder: holder.name }, lock);
    }
    return { restored, kept };
  });
}

/** Puts the previous good copy back in place of damaged files. The damaged ones are kept beside it. */
export async function repair(): Promise<{ repaired: string[]; needBackup: string[] }> {
  if (!fs.existsSync(keysDir())) throw new KeyError('not_set_up', 'The key manager is not set up yet. Run: zepher key setup');
  return withKeysLock(async () => {
    const repaired: string[] = [];
    const needBackup: string[] = [];
    const fix = (label: string, file: string, read: (from?: string) => unknown, required: boolean): void => {
      const damaged = isDamaged(() => read());
      if (!damaged && (fs.existsSync(file) || !required)) return;
      let good = false;
      try { good = read(`${file}.prev`) !== undefined; } catch { /* That one is damaged too. */ }
      if (!good) {
        needBackup.push(label);
        return;
      }
      if (damaged) fs.renameSync(file, `${file}.damaged-${stamp()}`);
      stageFile(file, fs.readFileSync(`${file}.prev`), 0o600).commit();
      repaired.push(label);
    };
    fix('settings', configPath(), readConfig, true);
    for (const id of storeIds()) fix(id, storePath(id), from => readStore(id, from), false);
    return { repaired, needBackup };
  });
}

/** Removes the key manager and the ID files it put in projects. Nothing else is touched. */
export async function uninstall(): Promise<{ removed: boolean; unreadable: string[] }> {
  if (!fs.existsSync(keysDir())) return { removed: false, unreadable: [] };
  const unreadable: string[] = [];
  await withKeysLock(async lock => {
    const config = readConfig();
    const holder = config && getHolder(config.holder, keysDir());
    if (holder?.locked()) throw new KeyError('locked', 'Your login keyring is locked, so the main key cannot be removed. Unlock it and try again. Nothing was changed.');
    for (const id of storeIds().filter(isProjectId)) {
      try {
        for (const folder of readStore(id)?.folders ?? []) removeProjectId(folder, id);
      } catch {
        unreadable.push(id);
      }
    }
    lock.assertHeld();
    if (config && holder) {
      holder.remove(config.recipient);
      if (holder.get(config.recipient)) throw new KeyError('keyring_unavailable', 'The main key could not be removed from the keyring. Try again.');
    }
  });
  fs.rmSync(keysDir(), { recursive: true, force: true });
  try { fs.rmdirSync(path.dirname(keysDir())); } catch { /* ~/.zepher holds other things. */ }
  return { removed: true, unreadable };
}
