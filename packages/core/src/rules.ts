import fs from 'fs';
import path from 'path';
import yaml from 'yaml';
import { ZEPHER_DIR, GLOBAL_ZEPHER_DIR, RULES_DIR } from './constants.js';
import { Rule } from './types.js';
import { loadRulesFromDir } from './state-resolver.js';
import { writeNewFile } from './files.js';
import { refuseSecrets } from './secrets.js';

export function addRule(
  options: {
    content: string;
    title?: string;
    id?: string;
    priority?: number;
    tags?: string[];
    global?: boolean;
    projectRoot?: string;
    globs?: string[];
    alwaysApply?: boolean;
  }
): { filePath: string; rule: Rule } {
  refuseSecrets(options.title, options.content);
  const baseDir = options.global
    ? path.join(GLOBAL_ZEPHER_DIR, RULES_DIR)
    : path.join(options.projectRoot || process.cwd(), ZEPHER_DIR, RULES_DIR);

  const cleanTitle = options.title || options.id || 'rule';
  const wantedId = (options.id || cleanTitle).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-|-$/g, '') || 'rule';

  const frontmatter: Record<string, any> = {
    title: options.title || wantedId,
    priority: options.priority ?? 50,
    tags: options.tags || []
  };

  if (options.globs && options.globs.length > 0) {
    frontmatter.globs = options.globs;
  }
  if (typeof options.alwaysApply === 'boolean') {
    frontmatter.alwaysApply = options.alwaysApply;
  }

  const cleanId = writeNewFile(baseDir, wantedId, '.md', id => `---\n${yaml.stringify({ id, ...frontmatter })}---\n\n${options.content.trim()}\n`);
  const fileName = `${cleanId}.md`;

  const rule: Rule = {
    id: cleanId,
    title: options.title || wantedId,
    content: options.content.trim(),
    tags: options.tags || [],
    priority: options.priority ?? 50,
    scope: options.global ? 'global' : 'local',
    sourceFile: fileName,
    globs: options.globs,
    alwaysApply: options.alwaysApply
  };

  return { filePath: path.join(baseDir, fileName), rule };
}

export function listAllRules(projectRoot: string): { global: Rule[]; local: Rule[] } {
  const globalRulesDir = path.join(GLOBAL_ZEPHER_DIR, RULES_DIR);
  const localRulesDir = path.join(projectRoot, ZEPHER_DIR, RULES_DIR);

  return {
    global: loadRulesFromDir(globalRulesDir, 'global'),
    local: loadRulesFromDir(localRulesDir, 'local')
  };
}

export function removeRule(ruleId: string, global: boolean = false, projectRoot: string = process.cwd()): boolean {
  const baseDir = global
    ? path.join(GLOBAL_ZEPHER_DIR, RULES_DIR)
    : path.join(projectRoot, ZEPHER_DIR, RULES_DIR);

  if (!fs.existsSync(baseDir)) return false;

  const files = fs.readdirSync(baseDir);
  for (const file of files) {
    const ext = path.extname(file).toLowerCase();
    const base = path.basename(file, ext);
    if (base === ruleId) {
      fs.unlinkSync(path.join(baseDir, file));
      return true;
    }
  }

  return false;
}
