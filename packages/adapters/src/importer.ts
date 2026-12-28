import fs from 'fs';
import path from 'path';
import { WATERMARK_HEADER, addRule, isWatermarked, stripWatermark } from '@zepher/core';
import { ALL_ADAPTERS } from './registry.js';

export interface ImportResult {
  importedCount: number;
  files: string[];
  skipped: string[];
}

export interface ImportedRule {
  title: string;
  content: string;
}

/** Sections that Zepher writes into every file it generates. They are not rules. */
const GENERATED_SECTIONS = ['Mandatory Verification & Pre-Commit Hooks', 'Available Zepher Skills', 'Available Skills', 'Project Skills & Workflows',
  'Zepher Context Integration', 'Zepher Context', 'Context Strategy', 'Workflow Guidelines'];

/** Turns each section into a rule; smaller headings stay inside it. Text before the first heading gets the fallback title. */
export function parseRules(raw: string, fallbackTitle: string): ImportedRule[] {
  const generated = raw.includes(WATERMARK_HEADER);
  const headings = generated ? /^#{1,3}\s+(.+)$/ : /^#{1,2}\s+(.+)$/; // Zepher writes one ### per rule.
  const text = stripWatermark(raw).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
  const sections = [{ title: fallbackTitle, lines: [] as string[] }];
  let fence = '';
  for (const line of text.split(/\r?\n/)) {
    const mark = /^\s*(```|~~~)/.exec(line)?.[1];
    if (mark && (!fence || fence === mark)) fence = fence ? '' : mark;
    const heading = fence ? null : headings.exec(line);
    if (heading) sections.push({ title: heading[1].replace(/\s*\((Priority: \d+|Scope: [a-z]+)\)$/, '').trim(), lines: [] });
    else if (line.trim() !== '@AGENTS.md') sections[sections.length - 1].lines.push(line);
  }
  return sections
    .map(s => ({ title: s.title, content: s.lines.join('\n').trim() }))
    .filter(s => s.content && !(generated && GENERATED_SECTIONS.includes(s.title)))
    .flatMap(s => {
      // Windsurf files made by Zepher hold one rule per line.
      if (!generated || s.title !== 'Project Instructions') return [s];
      return [...s.content.matchAll(/^- \*\*(.+?)\*\*: (.+)$/gm)].map(([, title, content]) => ({ title, content }));
    });
}

function filesAt(projectRoot: string, target: string): string[] {
  const full = path.join(projectRoot, target);
  if (!fs.existsSync(full)) return [];
  if (!fs.statSync(full).isDirectory()) return [target];
  return fs.readdirSync(full).filter(f => /\.mdc?$/.test(f)).map(f => path.posix.join(target, f));
}

export async function importExistingConfigs(projectRoot: string, options: { force?: boolean } = {}): Promise<ImportResult> {
  const result: ImportResult = { importedCount: 0, files: [], skipped: [] };

  for (const adapter of ALL_ADAPTERS) {
    // JSON files hold settings, not rules.
    for (const target of adapter.targetFiles.filter(t => !t.endsWith('.json')).flatMap(t => filesAt(projectRoot, t))) {
      const fullPath = path.join(projectRoot, target);
      if (isWatermarked(fullPath) && !options.force) {
        result.skipped.push(`${target} (already managed by Zepher)`);
        continue;
      }
      const rules = parseRules(fs.readFileSync(fullPath, 'utf-8'), `Imported ${adapter.name} Rule`);
      let imported = 0;
      for (const rule of rules) {
        try {
          addRule({ projectRoot, ...rule, id: `${adapter.id}-${rule.title}`, tags: ['imported', adapter.id] });
          imported++;
        } catch (err: any) {
          result.skipped.push(`${target}, section "${rule.title}" (${err.message})`);
        }
      }
      result.importedCount += imported;
      if (imported > 0) result.files.push(target);
    }
  }

  return result;
}
