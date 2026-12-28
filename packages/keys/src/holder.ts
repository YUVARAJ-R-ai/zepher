import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import { atomicWrite } from '@zepher/core/dist/atomic.js';
import { KeyError } from './errors.js';

export type HolderName = 'linux-keyring' | 'macos-keychain' | 'windows-dpapi' | 'file';

/** A place that keeps the main key. `account` is the public half, so two setups never mix. */
export interface KeyHolder {
  readonly name: HolderName;
  /** Throws keyring_unavailable when the place cannot be reached. Must never open a window. */
  locked(): boolean;
  /** Undefined when the main key is not there. */
  get(account: string): string | undefined;
  set(account: string, secret: string): void;
  remove(account: string): void;
}

const SERVICE = 'zepher';

function call(command: string, args: string[], input?: string, timeout = 1500, env = process.env): { status: number | null; stdout: string } {
  const res = spawnSync(command, args, { input: input ?? '', encoding: 'utf-8', timeout, env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  if (res.error) {
    throw new KeyError('keyring_unavailable', 'The login keyring did not answer. Log in to your desktop (or start the keyring) and try again.');
  }
  return { status: res.status, stdout: res.stdout };
}

function mustWork(res: { status: number | null }): void {
  if (res.status !== 0) throw new KeyError('keyring_unavailable', 'The login keyring refused the request. Unlock it and try again.');
}

const linuxKeyring: KeyHolder = {
  name: 'linux-keyring',
  locked() {
    // Asked over D-Bus first, because secret-tool would open an unlock window.
    const at = '/org/freedesktop/secrets/aliases/default';
    let res: { status: number | null; stdout: string };
    try {
      res = call('busctl', ['--user', 'get-property', 'org.freedesktop.secrets', at, 'org.freedesktop.Secret.Collection', 'Locked']);
    } catch {
      res = call('gdbus', ['call', '--session', '--dest', 'org.freedesktop.secrets', '--object-path', at,
        '--method', 'org.freedesktop.DBus.Properties.Get', 'org.freedesktop.Secret.Collection', 'Locked']);
    }
    mustWork(res);
    return /\btrue\b/.test(res.stdout);
  },
  get(account) {
    const res = call('secret-tool', ['lookup', 'service', SERVICE, 'account', account]);
    return res.status === 0 && res.stdout.trim() ? res.stdout.trim() : undefined;
  },
  set(account, secret) {
    mustWork(call('secret-tool', ['store', '--label=Zepher main key', 'service', SERVICE, 'account', account], secret, 5000));
  },
  remove(account) {
    call('secret-tool', ['clear', 'service', SERVICE, 'account', account]);
  }
};

const macKeychain: KeyHolder = {
  name: 'macos-keychain',
  locked: () => call('security', ['show-keychain-info']).status !== 0,
  get(account) {
    const res = call('security', ['find-generic-password', '-s', SERVICE, '-a', account, '-w']);
    return res.status === 0 && res.stdout.trim() ? res.stdout.trim() : undefined;
  },
  set(account, secret) {
    // `security -i` reads the command from stdin, so the key never shows in the process list.
    mustWork(call('security', ['-i'], `add-generic-password -U -s ${SERVICE} -a ${account} -w ${secret}\n`, 5000));
  },
  remove(account) {
    call('security', ['delete-generic-password', '-s', SERVICE, '-a', account]);
  }
};

/** PowerShell 7 hands its own module folder down, and Windows PowerShell cannot load the encryption commands from there. */
const powershell = (script: string, input: string): { status: number | null; stdout: string } => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toLowerCase() !== 'psmodulepath'));
  return call('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], input, 10_000, env);
};

/** Windows locks the file to the logged-in user (DPAPI), so there is no separate locked state. */
const windowsDpapi = (dir: string): KeyHolder => {
  const file = path.join(dir, 'master.dpapi');
  return {
    name: 'windows-dpapi',
    locked: () => false,
    get() {
      if (!fs.existsSync(file)) return undefined;
      const res = powershell('$s = [Console]::In.ReadToEnd().Trim() | ConvertTo-SecureString; ' +
        '[Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))', fs.readFileSync(file, 'utf-8'));
      return res.status === 0 && res.stdout.trim() ? res.stdout.trim() : undefined;
    },
    set(_account, secret) {
      const res = powershell('[Console]::In.ReadToEnd().Trim() | ConvertTo-SecureString -AsPlainText -Force | ConvertFrom-SecureString', secret);
      mustWork(res);
      atomicWrite(file, res.stdout.trim(), 0o600);
    },
    remove: () => fs.rmSync(file, { force: true })
  };
};

const protectedFile = (dir: string): KeyHolder => {
  const file = path.join(dir, 'master.key');
  const readableByOthers = (): boolean => process.platform !== 'win32' && (fs.statSync(file).mode & 0o077) !== 0;
  return {
    name: 'file',
    locked: () => false,
    get() {
      if (!fs.existsSync(file)) return undefined;
      if (readableByOthers()) {
        throw new KeyError('not_allowed', `Other users can read your main key file. Run: chmod 600 ${file}`);
      }
      return fs.readFileSync(file, 'utf-8').trim() || undefined;
    },
    set(_account, secret) {
      // Some drives accept chmod and ignore it, so try an empty file before writing the key.
      if (!fs.existsSync(file)) atomicWrite(file, '', 0o600);
      if (readableByOthers()) {
        if (fs.statSync(file).size === 0) fs.rmSync(file, { force: true });
        throw new KeyError('not_allowed', `The drive holding ${dir} cannot protect files, so the main key was not saved there.`);
      }
      atomicWrite(file, secret + '\n', 0o600);
    },
    remove: () => fs.rmSync(file, { force: true })
  };
};

export function getHolder(name: HolderName, dir: string): KeyHolder {
  switch (name) {
    case 'linux-keyring': return linuxKeyring;
    case 'macos-keychain': return macKeychain;
    case 'windows-dpapi': return windowsDpapi(dir);
    case 'file': return protectedFile(dir);
    default: throw new KeyError('newer_version', 'The main key is kept in a place this Zepher does not know. Update Zepher.');
  }
}

/** Finds the best place on this computer. The file is only chosen here, at setup, never later as a silent fallback. */
export function pickHolder(dir: string, useKeyring: boolean): KeyHolder {
  const native = ({ linux: linuxKeyring, darwin: macKeychain, win32: windowsDpapi(dir) } as Record<string, KeyHolder | undefined>)[process.platform];
  if (!useKeyring || !native) return protectedFile(dir);
  let locked: boolean;
  try {
    locked = native.locked();
  } catch {
    return protectedFile(dir);
  }
  if (locked) throw new KeyError('locked', 'Your login keyring is locked. Unlock it and run this again, or add --no-keyring to use a protected file.');
  return native;
}
