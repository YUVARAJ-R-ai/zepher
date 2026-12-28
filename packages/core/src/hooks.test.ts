import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { installGitHooks, removeHook, uninstallGitHooks } from './hooks.js';
import { runHooks } from './hooks-runner.js';
import { loadHooksFromDir } from './state-resolver.js';

describe('hooks', () => {
  let root: string;
  let dir: string;
  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zepher-hooks-')));
    dir = path.join(root, '.zepher', 'hooks');
    fs.mkdirSync(dir, { recursive: true });
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it.each([
    ['x.yaml', 'name: x\nstage: pre-commit\nrun: echo "a": b: c\n'], ['x.json', '{'],
    ['x.yaml', 'name: x\nstage: precommit\nrun: "true"\n'], ['x.yaml', 'name: x\nstage: pre-commit\n']
  ])('a broken %s is an error that names the file, never a check that is skipped', (file, text) => {
    fs.writeFileSync(path.join(dir, file), text);
    expect(() => loadHooksFromDir(dir, 'local')).toThrow(file);
  });

  it.each(['h.json', 'h.yaml'])('removing one hook from %s keeps the others', (file) => {
    const all = [{ name: 'a', stage: 'pre-commit', run: 'true' }, { name: 'b', stage: 'pre-commit', run: 'false' }];
    fs.writeFileSync(path.join(dir, file), JSON.stringify(all));
    expect(removeHook('a', { projectRoot: root })).toBe(true);
    expect(loadHooksFromDir(dir, 'local').map(h => h.name)).toEqual(['b']);
  });

  it('a check may print a lot, and a failed one gives its exit code', () => {
    const hook = (run: string) => ({ name: 'h', stage: 'pre-commit' as const, run, scope: 'local' as const });
    const script = path.join(root, 'loud.cjs');
    fs.writeFileSync(script, 'process.stdout.write("x".repeat(2e6) + "\\n")');
    // Output goes to the real screen, so this runs in its own process to keep the test log short.
    const loud = `node ${JSON.stringify(script)} > ${process.platform === 'win32' ? 'NUL' : '/dev/null'}`;
    expect(runHooks('pre-commit', [hook(loud)], root)[0].success).toBe(true);
    expect(runHooks('pre-commit', [hook('exit 3')], root)[0]).toMatchObject({ success: false, error: 'exit code 3' });
  });

  it('installs from a worktree into the hooks folder git really uses', () => {
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, stdio: 'ignore' });
    const main = path.join(root, 'main');
    fs.mkdirSync(main);
    git(main, 'init');
    git(main, 'commit', '--allow-empty', '-m', 'x');
    git(main, 'worktree', 'add', '../side');
    const side = path.join(root, 'side');
    expect(installGitHooks(side).success).toBe(true);
    expect(fs.readFileSync(path.join(main, '.git/hooks/pre-commit'), 'utf-8')).toContain('zepher hook run pre-commit');
    uninstallGitHooks(side);
    expect(fs.existsSync(path.join(main, '.git/hooks/pre-commit'))).toBe(false);

    fs.writeFileSync(path.join(os.homedir(), '.gitconfig'), `[core]\n\thooksPath = ${path.join(root, 'shared').replace(/\\/g, '/')}\n`);
    try {
      expect(installGitHooks(side).success).toBe(false);
      expect(fs.existsSync(path.join(root, 'shared'))).toBe(false);
    } finally {
      fs.rmSync(path.join(os.homedir(), '.gitconfig'));
    }
  });
});
