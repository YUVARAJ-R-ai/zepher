import { buildSync } from 'esbuild';
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

export interface Result { status: number | null; signal: string | null; stdout: string; stderr: string }

const repo = path.resolve(__dirname, '../../../..');

/** The real command in a temporary home. Runs are async so tests can go side by side. */
export function makeSandbox(external: string[] = []) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zepher-cli-keys-')));
  buildSync({
    entryPoints: [path.join(repo, 'apps/cli/src/index.ts'), path.join(repo, 'apps/cli/src/keys.ts')],
    bundle: true, platform: 'node', format: 'esm', packages: 'external', external, outdir: path.join(tmp, 'app/dist')
  });
  fs.writeFileSync(path.join(tmp, 'app/package.json'), '{"type":"module"}');
  fs.mkdirSync(path.join(tmp, 'app/bin'));
  fs.copyFileSync(path.join(repo, 'apps/cli/bin/zepher.js'), path.join(tmp, 'app/bin/zepher.js'));
  fs.symlinkSync(path.join(repo, 'node_modules'), path.join(tmp, 'app/node_modules'));
  const bin = path.join(tmp, 'app/bin/zepher.js');
  let count = 0;

  /** A separate home and project, so tests do not share anything. */
  const user = () => {
    const base = path.join(tmp, `user-${count++}`);
    const home = path.join(base, 'home');
    const project = path.join(base, 'app');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(path.join(project, '.git'), { recursive: true });
    const env = { ...process.env, HOME: home, USERPROFILE: home };
    const start = (args: string[], extra: NodeJS.ProcessEnv = {}, cwd = project) => spawn(process.execPath, [bin, ...args], { cwd, env: { ...env, ...extra } });
    const run = (args: string[], input = '', extra: NodeJS.ProcessEnv = {}, cwd = project) => new Promise<Result>(resolve => {
      const child = start(args, extra, cwd);
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', d => { stdout += d; });
      child.stderr.on('data', d => { stderr += d; });
      child.on('close', (status, signal) => resolve({ status, signal, stdout, stderr }));
      child.stdin.on('error', () => undefined);
      child.stdin.end(input);
    });
    return { base, home, project, start, run, keys: path.join(home, '.zepher', 'keys') };
  };
  return { tmp, bin, user, remove: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

export type User = ReturnType<ReturnType<typeof makeSandbox>['user']>;
