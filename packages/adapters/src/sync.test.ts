import { it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { addRule, removeRule } from '@zepher/core';
import { importExistingConfigs, parseRules } from './importer.js';
import { runSync, verifySyncDrift } from './sync.js';

let root: string;
const p = (...s: string[]) => path.join(root, ...s);
const put = (rel: string, text: string) => {
  fs.mkdirSync(path.dirname(p(rel)), { recursive: true });
  fs.writeFileSync(p(rel), text);
};
const read = (rel: string) => fs.readFileSync(p(rel), 'utf-8');
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'zepher-sync-'));
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });

it('leaves hand-edited files and unreadable tool lists alone, and says so', async () => {
  put('.cursor/mcp.json', '{ // mine\n "mcpServers": {"other": {}} }');
  await runSync(root, { adapter: 'cursor' });
  expect(read('.cursor/mcp.json')).toContain('other');
  fs.appendFileSync(p('.cursorrules'), 'MY NOTE\n');
  const res = await runSync(root, { adapter: 'cursor' });
  expect(res.success).toBe(false);
  expect(res.filesSkipped.map(f => f.file)).toEqual(['.cursorrules', '.cursor/mcp.json']);
  expect(read('.cursorrules')).toContain('MY NOTE');
  await runSync(root, { adapter: 'cursor', force: true });
  expect(read('.cursorrules')).not.toContain('MY NOTE');
});

it('cursor rules start with their settings and go away with their rule', async () => {
  put('.cursor/rules/own.mdc', 'written by hand');
  addRule({ projectRoot: root, content: 'ts only', title: 'tsrule', globs: ['**/*.ts'] });
  await runSync(root);
  expect(read('.cursor/rules/tsrule.mdc').startsWith('---\ndescription: tsrule\n')).toBe(true);
  expect((await verifySyncDrift(root)).inSync).toBe(true);
  removeRule('tsrule', false, root);
  expect((await verifySyncDrift(root)).drifts.map(d => d.file)).toEqual(['.cursor/rules/tsrule.mdc']);
  expect((await runSync(root, { dryRun: true })).filesRemoved).toEqual(['.cursor/rules/tsrule.mdc']);
  expect(fs.existsSync(p('.cursor/rules/tsrule.mdc'))).toBe(true);
  await runSync(root);
  expect(fs.readdirSync(p('.cursor/rules'))).toEqual(['own.mdc']);
  expect((await verifySyncDrift(root)).inSync).toBe(true);
});

it('generated files do not depend on a local .env', async () => {
  put('.env', 'MADE_UP_NAME=x\n');
  await runSync(root);
  expect(read('CLAUDE.md')).not.toContain('MADE_UP_NAME');
  fs.rmSync(p('.env'));
  expect((await verifySyncDrift(root)).inSync).toBe(true);
});

it('registers Zepher where Claude Code looks for project tools', async () => {
  await runSync(root, { adapter: 'claude' });
  expect(JSON.parse(read('.mcp.json')).mcpServers.zepher.command).toBe('zepher');
});

it('skipHooks runs no project command', async () => {
  put('.zepher/hooks/x.yaml', 'name: x\nstage: pre-sync\nrun: echo hi > RAN\n');
  expect((await runSync(root, { skipHooks: true })).hooksRun).toBe(0);
  expect(fs.existsSync(p('RAN'))).toBe(false);
  await runSync(root);
  expect(fs.existsSync(p('RAN'))).toBe(true);
});

it('imports every section, also from a folder of rules, and is safe to repeat', async () => {
  put('.cursor/rules/a.mdc', '---\nglobs: x\n---\nFolder rule\n');
  put('.github/copilot-instructions.md', 'Intro\n\n## Style\nUse tabs.\n### Names\nShort.\n\n## Style\nNo semicolons.\n');
  put('.windsurfrules', 'Plain text\n');
  const res = await importExistingConfigs(root);
  expect(res).toMatchObject({ importedCount: 5, skipped: [] });
  const all = () => fs.readdirSync(p('.zepher/rules')).map(f => read(`.zepher/rules/${f}`)).join();
  for (const text of ['Folder rule', 'Intro', 'Use tabs.\n### Names\nShort.', 'No semicolons.', 'Plain text']) expect(all()).toContain(text);
});

it('a section with a key is skipped and named, the rest still comes in', async () => {
  put('CLAUDE.md', '## Good\nfine\n\n## Bad\nghp_' + 'aB3d'.repeat(9) + '\n');
  const res = await importExistingConfigs(root);
  expect(res.importedCount).toBe(1);
  expect(res.skipped.join()).toContain('"Bad"');
  expect(res.skipped.join()).not.toContain('ghp_');
});

it('headings inside code blocks are not sections', () => {
  expect(parseRules('## Run\n```sh\n# comment\nmake\n```\n', 'x')).toEqual([{ title: 'Run', content: '```sh\n# comment\nmake\n```' }]);
});
