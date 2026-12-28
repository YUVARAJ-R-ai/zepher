import { KeyError } from './errors.js';

/** Which agent is running us, if any. A program can lie about this: it limits accidents, not attacks. */
export function detectAgent(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.ZEPHER_AGENT) return env.ZEPHER_AGENT.toLowerCase();
  if (env.CLAUDECODE) return 'claude-code';
  if (env.GEMINI_CLI) return 'gemini-cli';
  if (env.CURSOR_AGENT) return 'cursor';
  return undefined;
}

/** "claude" also covers "claude-code". */
export function agentMayUse(rule: string[], agent: string): boolean {
  const name = agent.toLowerCase();
  return rule.some(r => r === 'all' || r === name || name.startsWith(`${r}-`));
}

export function parseAgents(text: string): string[] {
  if (text === 'none') return [];
  const names = text.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  if (names.length === 0 || names.some(n => !/^[a-z0-9._-]{1,40}$/.test(n))) {
    throw new KeyError('usage', 'Agents must be a list like claude,cursor or the word all or none.');
  }
  return names.includes('all') ? ['all'] : [...new Set(names)];
}

export function requirePerson(action: string): void {
  if (detectAgent()) throw new KeyError('not_allowed', `Only you can ${action}, not an agent. Run it yourself in a terminal.`);
}
