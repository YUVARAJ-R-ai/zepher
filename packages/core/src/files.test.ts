import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { isSafeName, writeNewFile } from './files.js';
import { addWatermark, checkFileWriteSafety, isHandEdited, safeMergeJsonFile, safeWriteFile, stripWatermark } from './safety.js';
import { addRule, listAllRules } from './rules.js';
import { bootstrapAgent } from './bootstrap.js';
import { loadLockfile } from './state-resolver.js';

let root: string;
const p = (...s: string[]) => path.join(root, ...s);
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'zepher-files-')); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

it('only accepts names that stay in their folder', () => {
  for (const bad of ['', ' ', '.', '..', '...', '../x', 'a/b', 'a\\b', '/x', 'x\0']) expect(isSafeName(bad)).toBe(false);
  for (const good of ['x', 'fix-login', 'a.b', '.x', 'v1..2']) expect(isSafeName(good)).toBe(true);
});

it('never replaces a file, and does not repeat an identical one', () => {
  expect([writeNewFile(root, 'a', '.md', () => '1'), writeNewFile(root, 'a', '.md', () => '2'), writeNewFile(root, 'a', '.md', () => '1')]).toEqual(['a', 'a_2', 'a']);
  expect(fs.readFileSync(p('a.md'), 'utf-8')).toBe('1');
  fs.mkdirSync(p('done'));
  fs.writeFileSync(p('done', 'b.md'), 'old');
  expect(writeNewFile(root, 'b', '.md', () => 'new', [p('done')])).toBe('b_2');
});

describe('rules', () => {
  it('two rules without a title, or with the same one, are both kept', () => {
    addRule({ projectRoot: root, content: 'Never log passwords' });
    addRule({ projectRoot: root, content: 'Use tabs' });
    addRule({ projectRoot: root, content: 'One', title: '日本' });
    expect(listAllRules(root).local.map(r => r.content).sort()).toEqual(['Never log passwords', 'One', 'Use tabs']);
    expect(new Set(listAllRules(root).local.map(r => r.id)).size).toBe(3);
  });

  it('refuses a key, survives a number as title, and ignores an id that is a path', () => {
    expect(() => addRule({ projectRoot: root, content: 'use ghp_' + 'aB3d'.repeat(9) })).toThrow('nothing was saved');
    fs.mkdirSync(p('.zepher/rules'), { recursive: true });
    fs.writeFileSync(p('.zepher/rules/n.md'), '---\nid: ../../x\ntitle: 2024\n---\ntext\n');
    expect(listAllRules(root).local[0]).toMatchObject({ id: 'n', title: '2024' });
  });
});

describe('generated files', () => {
  it.each(['# Title\n\ntext\n', '---\nglobs: a\n---\n\n# Title\n'])('knows its own file from an edited one', (content) => {
    const marked = addWatermark(content);
    expect(marked.startsWith('---')).toBe(content.startsWith('---'));
    expect(stripWatermark(marked)).toBe(content.trim());
    safeWriteFile(p('f.md'), content);
    expect(isHandEdited(p('f.md'))).toBe(false);
    fs.writeFileSync(p('f.md'), marked.replace(/\n/g, '\r\n')); // Git on Windows does this.
    expect(isHandEdited(p('f.md'))).toBe(false);
    fs.appendFileSync(p('f.md'), 'my note\n');
    expect(checkFileWriteSafety(p('f.md')).canWrite).toBe(false);
    expect(checkFileWriteSafety(p('f.md'), true).canWrite).toBe(true);
  });

  it.each(['{\n // mine\n "mcpServers": {}\n}', '[]', 'null'])('leaves a JSON file it cannot read alone: %s', (text) => {
    fs.writeFileSync(p('mcp.json'), text);
    expect(safeMergeJsonFile(p('mcp.json'), { a: 1 }).success).toBe(false);
    expect(fs.readFileSync(p('mcp.json'), 'utf-8')).toBe(text);
  });

  it('fills an empty JSON file', () => {
    fs.writeFileSync(p('mcp.json'), '');
    expect(safeMergeJsonFile(p('mcp.json'), { a: 1 }).success).toBe(true);
    expect(JSON.parse(fs.readFileSync(p('mcp.json'), 'utf-8'))).toEqual({ a: 1 });
  });
});

it('bootstrap keeps existing instructions, skills and agents', () => {
  fs.mkdirSync(p('.zepher/skills/testing'), { recursive: true });
  fs.mkdirSync(p('.zepher/agents'));
  fs.writeFileSync(p('AGENTS.md'), 'MY RULES\n');
  fs.writeFileSync(p('.zepher/skills/testing/SKILL.md'), 'mine');
  fs.writeFileSync(p('.zepher/agents/planner.md'), 'mine');
  bootstrapAgent(root);
  bootstrapAgent(root);
  const agents = fs.readFileSync(p('AGENTS.md'), 'utf-8');
  expect(agents.startsWith('MY RULES\n')).toBe(true);
  expect(agents.match(/persistent context layer/g)).toHaveLength(1);
  expect(fs.readFileSync(p('.zepher/skills/testing/SKILL.md'), 'utf-8')).toBe('mine');
  expect(fs.readFileSync(p('.zepher/agents/planner.md'), 'utf-8')).toBe('mine');
  expect(fs.existsSync(p('.zepher/skills/planning/SKILL.md'))).toBe(true);
});

it('an empty skill list is empty, a damaged one is an error', () => {
  fs.mkdirSync(p('.zepher'));
  fs.writeFileSync(p('.zepher/zepher-lock.yaml'), '');
  expect(loadLockfile(root).skills).toEqual({});
  fs.writeFileSync(p('.zepher/zepher-lock.yaml'), 'skills: {\n<<<<<<<');
  expect(() => loadLockfile(root)).toThrow('damaged');
});
