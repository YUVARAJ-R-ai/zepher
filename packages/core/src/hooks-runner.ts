import { spawnSync } from 'child_process';
import { Hook } from './types.js';

export interface HookRunResult {
  hook: Hook;
  success: boolean;
  error?: string;
}

/** The output goes straight to the screen, so it is never cut off and a failed check shows why. */
export function runHooks(stage: Hook['stage'], hooks: Hook[], projectRoot: string): HookRunResult[] {
  return hooks.filter(h => h.stage === stage).map(hook => {
    const { status, signal, error } = spawnSync(hook.run, { shell: true, cwd: projectRoot, stdio: ['ignore', 'inherit', 'inherit'] });
    if (status === 0) return { hook, success: true };
    return { hook, success: false, error: error?.message ?? (signal ? `stopped by ${signal}` : `exit code ${status}`) };
  });
}
