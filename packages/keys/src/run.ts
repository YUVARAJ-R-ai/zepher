import { spawn } from 'child_process';
import os from 'os';

export interface RunResult {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
}

export interface RunOptions {
  cwd: string;
  /** "inherit" shows the program's output; "ignore" throws it away. */
  output: 'inherit' | 'ignore';
  timeoutMs?: number;
}

/** Passwords for Zepher itself, which the started program has no need for. */
const OWN_SECRETS = ['ZEPHER_VAULT_KEY'];

/** Starts a program with the keys in its environment only. Rejects when it cannot be started. */
export function runWithValues(command: string[], values: Record<string, string>, opts: RunOptions): Promise<RunResult> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of OWN_SECRETS) delete env[name];
  Object.assign(env, values);
  return new Promise((resolve, reject) => {
    const child = spawn(command[0], command.slice(1), { cwd: opts.cwd, env, stdio: opts.output, windowsHide: true });
    let timedOut = false;
    let hardKill: NodeJS.Timeout | undefined;
    const timer = opts.timeoutMs === undefined ? undefined : setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      hardKill = setTimeout(() => child.kill('SIGKILL'), 3000);
    }, opts.timeoutMs);

    const forward = new Map<NodeJS.Signals, () => void>();
    if (opts.output === 'inherit') {
      for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT', 'SIGUSR2'] as NodeJS.Signals[]) {
        // In a terminal, Ctrl-C already reaches the program; sending it twice would force-quit some.
        const fromTerminal = process.stdin.isTTY && (signal === 'SIGINT' || signal === 'SIGQUIT');
        forward.set(signal, () => { if (!fromTerminal) child.kill(signal); });
      }
      for (const [signal, handler] of forward) {
        try { process.on(signal, handler); } catch { /* Not on Windows. */ }
      }
    }
    const done = (): void => {
      clearTimeout(timer);
      clearTimeout(hardKill);
      for (const [signal, handler] of forward) process.off(signal, handler);
    };
    child.on('error', err => { done(); reject(err); });
    child.on('close', (exitCode, signal) => { done(); resolve({ exitCode, signal, timedOut }); });
  });
}

/** What a shell would report for this result. */
export const shellExitCode = (r: RunResult): number => r.exitCode ?? 128 + (r.signal ? os.constants.signals[r.signal] : 0);
