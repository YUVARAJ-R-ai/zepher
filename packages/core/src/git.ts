import { execFileSync } from 'child_process';

/** What git prints, or undefined when git is missing or this is not a repository. */
export function runGit(cwd: string, ...args: string[]): string | undefined {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }).trimEnd();
  } catch {
    return undefined;
  }
}
