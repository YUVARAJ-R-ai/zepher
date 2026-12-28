import fs from 'fs';
import path from 'path';
import { parseArgs } from 'util';
import {
  approveFolder, backup, checkName, detectAgent, EXIT_CODES, findProject, getStatus, KeyError, keysDir, KeyStatus, listKeys,
  parseAgents, publicKey, putKeys, readEnvValues, removeKey, repair, requirePerson, resolveValues, restore, runWithValues,
  Scope, setAgents, setup, shellExitCode, toKeyError, uninstall
} from '@zepher/keys';
import { hiddenPrompt } from './prompt.js';

// This file is its own bundle, without the rest of the CLI, so the key commands start fast.

/** Version of the JSON below. Fields may be added; a change of meaning needs a new number. */
const JSON_VERSION = 1;

const HELP = `Usage: zepher key <command>

  setup [--no-keyring]             Set up the key manager (safe to run again)
  add NAME [--global]              Save a new key. The value is asked for hidden, or read from stdin
  list                             Show names, places, age and allowed agents. Never values
  replace NAME [--global]          Change the value of a key
  remove NAME [--global] [--yes]   Remove a key
  allow NAME --agents LIST         Which agents may use a key: claude,cursor or all or none
  approve [--yes]                  Let this folder use the project's keys (after a move or a new copy)
  import FILE [--replace]          Copy keys in from an .env file. The file is left alone
  import FILE --remove-original    Delete that .env after checking that every key in it is saved
  status                           Locked or not, plain keys found, old keys, vaults out of date
  watch                            Print a line whenever a key changes, until stopped
  id                               Show your public key, to join a team vault. Safe to share
  backup FILE                      Save everything in one password-locked file
  restore FILE [--no-keyring]      Bring back what is missing or damaged
  repair                           Go back to the last good copy of a damaged file
  uninstall [--yes]                Remove the key manager. Offers a backup first

  --json works with every command except watch, which always prints JSON lines.
  --project ID picks a project by its ID (see list --json) for add, replace, remove and allow.

Run a program with keys:

  zepher run [--keys A,B] [--global] [--agent NAME] -- <command>
`;

const OPTIONS = {
  global: { type: 'boolean', short: 'g' },
  project: { type: 'string' },
  agents: { type: 'string' },
  agent: { type: 'string' },
  keys: { type: 'string' },
  json: { type: 'boolean' },
  yes: { type: 'boolean', short: 'y' },
  replace: { type: 'boolean' },
  'remove-original': { type: 'boolean' },
  'no-keyring': { type: 'boolean' },
  'no-backup': { type: 'boolean' },
  help: { type: 'boolean', short: 'h' }
} as const;

type Options = ReturnType<typeof parse>['values'];

function parse(args: string[]) {
  try {
    return parseArgs({ args, options: OPTIONS, allowPositionals: true, strict: true });
  } catch {
    // Node's own message repeats what was typed, which could be a key.
    throw new KeyError('usage', 'One of the options is not known or is missing its value. See: zepher key --help');
  }
}

async function readStdin(): Promise<string> {
  // Not readFileSync(0): that fails when the sender has not written anything yet.
  const parts: Buffer[] = [];
  for await (const part of process.stdin) parts.push(part);
  const text = Buffer.concat(parts).toString('utf-8');
  return text.replace(/\r?\n$/, '');
}

/** From a hidden prompt, or stdin when something is piped in. Never from the command line. */
async function secretInput(question: string, confirm: boolean): Promise<string> {
  return process.stdin.isTTY ? hiddenPrompt(question, confirm, 'pipe it in') : readStdin();
}

async function confirmed(question: string, opts: Options): Promise<void> {
  if (opts.yes) return;
  if (!process.stdin.isTTY) throw new KeyError('usage', 'This needs your OK. Run it in a terminal, or add --yes. Nothing was changed.');
  const { confirm } = await import('@inquirer/prompts');
  if (!await confirm({ message: question, default: false }, { output: process.stderr })) {
    throw new KeyError('usage', 'Stopped. Nothing was changed.');
  }
}

function scopeOf(opts: Options): Scope {
  if (opts.global && opts.project) throw new KeyError('usage', 'Use --global or --project, not both.');
  if (opts.global) return { global: true };
  return opts.project !== undefined ? { projectId: opts.project } : { folder: process.cwd() };
}

interface Output {
  /** Extra fields for --json. */
  data?: object;
  text: string;
}

const HOLDER_TEXT: Record<string, string> = {
  'linux-keyring': 'your login keyring',
  'macos-keychain': 'your macOS keychain',
  'windows-dpapi': 'a file locked to your Windows account',
  file: 'a protected file in your home folder'
};

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

function statusText(s: KeyStatus): string {
  const state = {
    not_set_up: 'Not set up yet. Run: zepher key setup',
    unlocked: `Unlocked. The main key is in ${HOLDER_TEXT[s.holder ?? '']}.`,
    locked: 'Locked. Unlock your login keyring to use your keys.',
    main_key_missing: 'The main key is missing. Run: zepher key restore <backup file>',
    keyring_unavailable: 'The login keyring does not answer. Log in to your desktop and try again.'
  }[s.state];
  const lines = [state, `Keys: ${s.counts.global} global, ${s.counts.project} in projects`];
  if (s.state !== 'not_set_up') {
    lines.push(!s.backup.madeAt ? '! No backup yet. Run: zepher key backup <file>'
      : `Backup: ${s.backup.madeAt.slice(0, 10)}${s.backup.outOfDate ? ' (keys changed since then, make a new one)' : ''}`);
  }
  for (const p of s.plainKeys) lines.push(`! ${plural(p.count, 'plain key')} in ${p.file}`);
  for (const k of s.oldKeys) lines.push(`! ${k.name} is ${k.ageDays} days old`);
  for (const v of s.vaults) lines.push(`! Vault in ${v.folder}: ${v.problem ?? `out of date for ${v.outOfDate.join(', ')}`}`);
  for (const p of s.problems) lines.push(`! ${p.message}`);
  return lines.join('\n');
}

function listText(): Output {
  const list = listKeys();
  const rows = list.keys.map(k => [k.name, k.scope, k.project ?? '-', k.ageDays === 0 ? 'today' : plural(k.ageDays, 'day'), k.agents.join(', ') || 'only you']);
  const table = [['NAME', 'SCOPE', 'PROJECT', 'AGE', 'AGENTS'], ...rows];
  const widths = table[0].map((_h, i) => Math.max(...table.map(r => r[i].length)));
  const text = rows.length === 0 ? 'No keys yet. Add one with: zepher key add NAME --global'
    : table.map(r => r.map((c, i) => c.padEnd(widths[i])).join('  ').trimEnd()).join('\n');
  return { data: list, text: [text, ...list.problems.map(p => `! ${p.message}`)].join('\n') };
}

async function makeBackup(file: string): Promise<Output> {
  const res = await backup(file, await secretInput('Backup password (you need it to get your keys back):', true));
  const skipped = res.skipped.length > 0 ? `\n! ${plural(res.skipped.length, 'damaged store')} could not be included. Run: zepher key repair` : '';
  return { data: res, text: `✓ Backup saved to ${res.file}. Keep a copy on another device, and remember the password.${skipped}` };
}

async function askForBackup(question: string): Promise<string | undefined> {
  const { confirm, input } = await import('@inquirer/prompts');
  const context = { output: process.stderr };
  if (!await confirm({ message: question, default: true }, context)) return undefined;
  const day = new Date().toISOString().slice(0, 10);
  const file = await input({ message: 'Where to?', default: path.join(path.dirname(path.dirname(keysDir())), `zepher-keys-${day}.age`) }, context);
  return (await makeBackup(file)).text;
}

async function runSetup(opts: Options): Promise<Output> {
  const res = await setup({ keyring: !opts['no-keyring'] });
  if (!res.created) return { data: res, text: '✓ Already set up. Nothing was changed.' };
  const lines = [`✓ Set up. The main key is in ${HOLDER_TEXT[res.holder]}.`];
  if (process.stdin.isTTY && !opts.json) {
    try {
      lines.push(await askForBackup('Make a backup now? Without one, losing this computer means losing your keys.') ?? '! No backup yet. Run: zepher key backup <file>');
    } catch (err) {
      lines.push(`! No backup yet: ${err instanceof KeyError ? err.message : 'it was stopped'}. Run: zepher key backup <file>`);
    }
  } else {
    lines.push('! No backup yet. Run: zepher key backup <file>');
  }
  return { data: res, text: lines.join('\n') };
}

async function put(name: string, mode: 'add' | 'replace', opts: Options): Promise<Output> {
  checkName(name);
  if (opts.agents !== undefined) requirePerson('decide which agents may use a key');
  const agents = parseAgents(opts.agents ?? 'none');
  const scope = scopeOf(opts);
  const value = await secretInput(`Value for ${name}:`, false);
  const res = await putKeys(scope, new Map([[name, value]]), mode, agents);
  if (res.unchanged.length > 0) return { data: { name }, text: `✓ ${name} is already saved with this value.` };
  const who = mode === 'replace' ? '' : agents.length > 0 ? ` Agents that may use it: ${agents.join(', ')}.` : ` Only you can use it. To let an agent: zepher key allow ${name} --agents claude${opts.global ? ' --global' : ''}`;
  return { data: { name }, text: `✓ ${name} saved.${who}` };
}

async function importFile(file: string, opts: Options): Promise<Output> {
  const full = path.resolve(file);
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) throw new KeyError('not_found', `${full} is not a file.`);
  const env = readEnvValues(fs.readFileSync(full, 'utf-8'));
  const scope = scopeOf(opts);
  if (env.values.size === 0) throw new KeyError('usage', 'There are no keys with a value in that file.');

  if (opts['remove-original']) {
    requirePerson('delete an .env file');
    let saved: Record<string, string>;
    try {
      saved = await resolveValues({ folder: process.cwd(), names: [...env.values.keys()], globalOnly: opts.global });
    } catch (err) {
      const e = toKeyError(err);
      throw e.code === 'not_found' ? new KeyError('not_found', 'Some keys in this file are not saved yet, so it was left alone. Import it first.') : e;
    }
    const different = [...env.values].filter(([name, value]) => saved[name] !== value).map(([name]) => name);
    if (different.length > 0) throw new KeyError('already_exists', `The file was left alone: these keys differ from the saved ones: ${different.join(', ')}`);
    await confirmed(`Does the project work with "zepher run"? This deletes ${full}, with its comments.`, opts);
    fs.rmSync(full);
    return { data: { removed: full }, text: `✓ All ${plural(env.values.size, 'key')} are saved. ${full} was deleted.` };
  }

  const res = await putKeys(scope, env.values, opts.replace ? 'add-or-replace' : 'add');
  const lines = [`✓ ${plural(res.saved.length, 'key')} copied in, ${res.unchanged.length} already there. ${full} was not changed.`];
  if (env.empty.length > 0) lines.push(`! Skipped, they have no value: ${env.empty.join(', ')}`);
  if (env.unclear.length > 0) lines.push(`! Check these, programs may read them differently (a # or \${...} inside): ${env.unclear.join(', ')}`);
  lines.push(`Try your project: zepher run -- <command>`, `If it works, delete the plain file: zepher key import ${file} --remove-original`);
  return { data: { ...res, empty: env.empty, unclear: env.unclear }, text: lines.join('\n') };
}

async function runUninstall(opts: Options): Promise<Output> {
  requirePerson('remove the key manager');
  const lines: string[] = [];
  if (!opts.yes) {
    if (process.stdin.isTTY && listKeys().keys.length > 0) {
      const done = await askForBackup('Save a backup of your keys first?');
      if (done) lines.push(done);
    }
    await confirmed('Remove the key manager and all keys saved in it?', opts);
  } else if (!opts['no-backup'] && (await getStatus(process.cwd())).backup.outOfDate) {
    throw new KeyError('usage', 'Your latest keys are in no backup. Run "zepher key backup <file>" first, or add --no-backup to lose them. Nothing was changed.');
  }
  const res = await uninstall();
  lines.push(res.removed ? '✓ The key manager is gone. Your projects and .env files were not touched.' : '✓ It was not set up. Nothing to remove.');
  if (res.unreadable.length > 0) lines.push(`! ${plural(res.unreadable.length, 'damaged project store')} did not say its folder. A small .zepher/keys.json may be left there.`);
  return { data: res, text: lines.join('\n') };
}

/** Prints {"event":"ready"}, then {"event":"changed"} after each change. Ends with its parent. */
async function watch(): Promise<number> {
  const say = (event: string): void => { process.stdout.write(JSON.stringify({ version: JSON_VERSION, ok: true, event }) + '\n'); };
  const dir = keysDir();
  const projects = path.join(dir, 'projects');
  if ((await getStatus(process.cwd())).state === 'not_set_up') throw new KeyError('not_set_up', 'The key manager is not set up yet. Run: zepher key setup');
  fs.mkdirSync(projects, { recursive: true, mode: 0o700 });
  return new Promise(resolve => {
    let timer: NodeJS.Timeout | undefined;
    const parent = process.ppid;
    const end = (code: number): void => {
      watchers.forEach(w => w.close());
      clearInterval(alive);
      clearTimeout(timer);
      resolve(code);
    };
    const changed = (_event: string, file: string | null): void => {
      if (file && !file.endsWith('.json')) return; // Lock and temporary files.
      clearTimeout(timer);
      timer = setTimeout(() => {
        say('changed');
        if (!fs.existsSync(dir)) end(EXIT_CODES.not_set_up);
      }, 100);
    };
    const watchers = [dir, projects].map(d => fs.watch(d, changed));
    watchers.forEach(w => w.on('error', () => changed('', null)));
    const alive = setInterval(() => { if (process.ppid !== parent) end(0); }, 2000);
    process.stdout.on('error', () => end(0)); // The reader went away.
    say('ready');
  });
}

async function runProgram(args: string[]): Promise<number> {
  const split = args.indexOf('--');
  const { values: opts, positionals } = parse(split === -1 ? args : args.slice(0, split));
  if (opts.help) {
    process.stdout.write(HELP);
    return 0;
  }
  const command = split === -1 ? [] : args.slice(split + 1);
  if (command.length === 0 || positionals.length > 0) {
    throw new KeyError('usage', 'Put the command after two dashes, like: zepher run --keys OPENAI_API_KEY -- npm start');
  }
  const names = opts.keys?.split(',').map(s => s.trim()).filter(Boolean);
  if (names?.length === 0) throw new KeyError('usage', '--keys is empty. Is the variable you used set? The program was not started.');
  const values = await resolveValues({ folder: process.cwd(), names, agent: opts.agent ?? detectAgent(), globalOnly: opts.global });
  const result = await runWithValues(command, values, { cwd: process.cwd(), output: 'inherit' });
  if (result.signal && process.platform !== 'win32') {
    process.kill(process.pid, result.signal); // End the same way, so the caller sees the same thing.
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  return shellExitCode(result);
}

async function keyCommand(args: string[]): Promise<{ out?: Output; code: number }> {
  const { values: opts, positionals } = parse(args);
  const [command, target, ...extra] = positionals;
  if (opts.help || !command) return { out: { text: HELP.trimEnd() }, code: 0 };
  if (extra.length > 0) {
    throw new KeyError('usage', 'Too much was typed. Never put a value in the command: it stays in your shell history. If you just did, replace that key. Nothing was saved.');
  }
  const file = (): string => {
    if (!target) throw new KeyError('usage', `Say which file, like: zepher key ${command} <file>`);
    return target;
  };
  const ok = (out: Output): { out: Output; code: number } => ({ out, code: 0 });
  switch (command) {
    case 'setup': return ok(await runSetup(opts));
    case 'add':
    case 'replace': return ok(await put(target, command, opts));
    case 'list': return ok(listText());
    case 'remove': {
      const name = checkName(target);
      await confirmed(`Remove ${name}?`, opts);
      await removeKey(scopeOf(opts), name);
      return ok({ data: { name }, text: `✓ ${name} removed. If it may have leaked, also cancel it where you got it.` });
    }
    case 'allow': {
      requirePerson('decide which agents may use a key');
      const name = checkName(target);
      if (opts.agents === undefined) throw new KeyError('usage', 'Say which agents: --agents claude,cursor or all or none.');
      const agents = parseAgents(opts.agents);
      await setAgents(scopeOf(opts), name, agents);
      return ok({ data: { name, agents }, text: `✓ ${name} may be used by: ${agents.join(', ') || 'only you'}` });
    }
    case 'approve': {
      requirePerson('approve a folder');
      const project = findProject(process.cwd(), false);
      await confirmed(`Let ${project?.root ?? 'this folder'} use the keys of project "${project?.store?.name ?? 'unknown'}"?`, opts);
      const name = await approveFolder(process.cwd());
      return ok({ data: { project: name }, text: `✓ This folder may now use the keys of "${name}".` });
    }
    case 'import': return ok(await importFile(file(), opts));
    case 'status': {
      const status = await getStatus(process.cwd());
      return ok({ data: status, text: statusText(status) });
    }
    case 'id': {
      const id = await publicKey();
      return ok({ data: { publicKey: id }, text: id });
    }
    case 'watch': return { code: await watch() };
    case 'backup': return ok(await makeBackup(file()));
    case 'restore': {
      requirePerson('restore a backup');
      const res = await restore(file(), await secretInput('Backup password:', false), { keyring: !opts['no-keyring'] });
      return ok({ data: res, text: `✓ Restored: ${res.restored.join(', ') || 'only the main key'}.${res.kept.length > 0 ? ` Left as they were: ${res.kept.join(', ')}.` : ''}` });
    }
    case 'repair': {
      const res = await repair();
      const lines = [res.repaired.length > 0 ? `✓ Went back to the last good copy of: ${res.repaired.join(', ')}. Your latest change there may be missing.` : 'Nothing could be or needed to be repaired.'];
      if (res.needBackup.length > 0) lines.push(`! No good copy of: ${res.needBackup.join(', ')}. Run: zepher key restore <backup file>`);
      return { out: { data: res, text: lines.join('\n') }, code: res.needBackup.length > 0 ? EXIT_CODES.damaged : 0 };
    }
    case 'uninstall': return ok(await runUninstall(opts));
    default: throw new KeyError('usage', 'There is no such key command. See: zepher key --help');
  }
}

/** Prompt failures carry our own text; everything else is cleaned by toKeyError. */
function plainError(err: any): KeyError {
  if (err?.name === 'ExitPromptError') return new KeyError('usage', 'Stopped. Nothing was changed.');
  if (err?.name === 'PromptError') return new KeyError('usage', err.message);
  return toKeyError(err);
}

/** Entry for `zepher key …` and `zepher run …`. */
export async function runKeyCli(argv: string[]): Promise<void> {
  const [group, ...args] = argv;
  const json = group === 'key' && (args.includes('--json') || args[0] === 'watch');
  try {
    if (group === 'run') {
      process.exitCode = await runProgram(args);
      return;
    }
    const { out, code } = await keyCommand(args);
    if (out) process.stdout.write((json ? JSON.stringify({ version: JSON_VERSION, ok: true, ...out.data }) : out.text) + '\n');
    process.exitCode = code;
  } catch (err: any) {
    const startError = group === 'run' && String(err?.syscall).startsWith('spawn') ? err.code : undefined;
    if (startError) {
      const hint = process.platform === 'win32' ? ' On Windows, try: zepher run -- cmd /c <command>' : '';
      process.stderr.write(startError === 'ENOENT' ? `✗ That program was not found.${hint}\n` : `✗ That program could not be started (${startError}).${hint}\n`);
      process.exitCode = startError === 'ENOENT' ? 127 : 126;
      return;
    }
    const e = plainError(err);
    if (json) process.stdout.write(JSON.stringify({ version: JSON_VERSION, ok: false, error: { code: e.code, message: e.message } }) + '\n');
    else process.stderr.write(`✗ ${e.message}\n`);
    process.exitCode = group === 'run' ? 125 : EXIT_CODES[e.code];
  }
}
