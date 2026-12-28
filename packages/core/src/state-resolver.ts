import fs from 'fs';
import path from 'path';
import yaml from 'yaml';
import { 
  ZEPHER_DIR, GLOBAL_ZEPHER_DIR, RULES_DIR, SKILLS_DIR, HOOKS_DIR, LOCKFILE_NAME, VALID_HOOK_STAGES 
} from './constants.js';
import { isSafeName } from './files.js';
import { 
  UnifiedZepherState, Rule, SkillMeta, Hook, ZepherLockfile, ProjectMetadata 
} from './types.js';

function parseFrontmatter(raw: string): { data: Record<string, any>; content: string } {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (match) {
    try {
      const data = yaml.parse(match[1]) || {};
      return { data, content: match[2].trim() };
    } catch {
      return { data: {}, content: raw.trim() };
    }
  }
  return { data: {}, content: raw.trim() };
}

/** The ID becomes a file name in agent folders. */
const ruleId = (id: unknown, fallback: string): string => id && isSafeName(String(id)) ? String(id) : fallback;

export function loadRulesFromDir(dirPath: string, scope: 'global' | 'local'): Rule[] {
  if (!fs.existsSync(dirPath)) return [];
  const files = fs.readdirSync(dirPath);
  const rules: Rule[] = [];

  for (const file of files) {
    const filePath = path.join(dirPath, file);
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) continue;

    const ext = path.extname(file).toLowerCase();
    const raw = fs.readFileSync(filePath, 'utf-8');
    const baseId = path.basename(file, ext);

    if (ext === '.yaml' || ext === '.yml') {
      try {
        const parsed = yaml.parse(raw);
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (item && item.content) {
              const globs = Array.isArray(item.globs) ? item.globs : (typeof item.globs === 'string' ? item.globs.split(',').map((g: string) => g.trim()) : undefined);
              rules.push({
                id: ruleId(item.id, `${baseId}-${rules.length}`),
                title: String(item.title || item.id || baseId),
                content: String(item.content),
                tags: item.tags || [],
                priority: typeof item.priority === 'number' ? item.priority : 50,
                scope,
                sourceFile: file,
                override: Boolean(item.override),
                globs,
                alwaysApply: typeof item.alwaysApply === 'boolean' ? item.alwaysApply : undefined
              });
            }
          }
        } else if (parsed && parsed.content) {
          const globs = Array.isArray(parsed.globs) ? parsed.globs : (typeof parsed.globs === 'string' ? parsed.globs.split(',').map((g: string) => g.trim()) : undefined);
          rules.push({
            id: ruleId(parsed.id, baseId),
            title: String(parsed.title || baseId),
            content: String(parsed.content),
            tags: parsed.tags || [],
            priority: typeof parsed.priority === 'number' ? parsed.priority : 50,
            scope,
            sourceFile: file,
            override: Boolean(parsed.override),
            globs,
            alwaysApply: typeof parsed.alwaysApply === 'boolean' ? parsed.alwaysApply : undefined
          });
        }
      } catch {
        // Skip invalid yaml
      }
    } else if (ext === '.md' || ext === '.txt') {
      const { data, content } = parseFrontmatter(raw);
      const titleMatch = content.match(/^#\s+(.+)$/m);
      const title = String(data.title || (titleMatch ? titleMatch[1] : baseId));
      const globs = Array.isArray(data.globs) ? data.globs : (typeof data.globs === 'string' ? data.globs.split(',').map((g: string) => g.trim()) : undefined);

      rules.push({
        id: ruleId(data.id, baseId),
        title,
        content,
        tags: Array.isArray(data.tags) ? data.tags : [],
        priority: typeof data.priority === 'number' ? data.priority : 50,
        scope,
        sourceFile: file,
        override: Boolean(data.override),
        globs,
        alwaysApply: typeof data.alwaysApply === 'boolean' ? data.alwaysApply : undefined
      });
    }
  }

  return rules;
}

export function loadSkillsFromDir(dirPath: string, scope: 'global' | 'local'): SkillMeta[] {
  if (!fs.existsSync(dirPath)) return [];
  const entries = fs.readdirSync(dirPath);
  const skills: SkillMeta[] = [];

  for (const entry of entries) {
    const skillDir = path.join(dirPath, entry);
    if (!fs.statSync(skillDir).isDirectory()) continue;

    const skillFile = path.join(skillDir, 'SKILL.md');
    if (!fs.existsSync(skillFile)) continue;

    const raw = fs.readFileSync(skillFile, 'utf-8');
    const { data, content } = parseFrontmatter(raw);
    const titleMatch = content.match(/^#\s+(.+)$/m);
    const name = data.name || entry;
    const description = data.description || (titleMatch ? titleMatch[1] : name);
    const version = data.version ? String(data.version) : undefined;

    skills.push({
      name,
      description,
      version,
      trigger: data.trigger,
      scope,
      path: skillDir,
      content: raw
    });
  }

  return skills;
}

export function loadHooksFromDir(dirPath: string, scope: 'global' | 'local'): Hook[] {
  if (!fs.existsSync(dirPath)) return [];
  const files = fs.readdirSync(dirPath);
  const hooks: Hook[] = [];

  for (const file of files) {
    const filePath = path.join(dirPath, file);
    if (!fs.statSync(filePath).isFile()) continue;
    const ext = path.extname(file).toLowerCase();
    if (ext !== '.yaml' && ext !== '.yml' && ext !== '.json') continue;

    let parsed: any;
    try {
      const raw = fs.readFileSync(filePath, 'utf-8');
      parsed = ext === '.json' ? JSON.parse(raw) : yaml.parse(raw);
    } catch {
      // Skipping it would silently turn a safety check off.
      throw new Error(`The hook file ${filePath} cannot be read. Fix it or remove it.`);
    }
    if (parsed === null || parsed === undefined) continue;
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.hooks) ? parsed.hooks : [parsed];
    for (const h of list) {
      if (!h?.run || !VALID_HOOK_STAGES.includes(h.stage)) {
        throw new Error(`A hook in ${filePath} needs "run" and a "stage" (${VALID_HOOK_STAGES.join(', ')}). Fix it or remove it.`);
      }
      hooks.push({ name: String(h.name || `${path.basename(file, ext)}-${hooks.length}`), stage: h.stage, run: String(h.run), scope });
    }
  }

  return hooks;
}

export function getLockfilePath(projectRoot: string, isGlobal = false): string {
  if (isGlobal || projectRoot === GLOBAL_ZEPHER_DIR) {
    return path.join(GLOBAL_ZEPHER_DIR, LOCKFILE_NAME);
  }
  if (path.basename(projectRoot) === ZEPHER_DIR) {
    return path.join(projectRoot, LOCKFILE_NAME);
  }
  return path.join(projectRoot, ZEPHER_DIR, LOCKFILE_NAME);
}

export function loadLockfile(projectRoot: string, isGlobal = false): ZepherLockfile {
  const lockPath = getLockfilePath(projectRoot, isGlobal);
  let parsed: any;
  if (fs.existsSync(lockPath)) {
    try {
      parsed = yaml.parse(fs.readFileSync(lockPath, 'utf-8'));
    } catch {
      throw new Error(`${lockPath} is damaged, so nothing was changed. Fix it or bring back a good copy.`);
    }
  }
  return { version: '1.0', skills: parsed?.skills ?? {} };
}

export function saveLockfile(projectRoot: string, lockfile: ZepherLockfile, isGlobal = false): void {
  const lockPath = getLockfilePath(projectRoot, isGlobal);
  const dir = path.dirname(lockPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(lockPath, yaml.stringify(lockfile), 'utf-8');
}

export async function resolveUnifiedState(
  projectRoot: string,
  options: { projectOnly?: boolean } = {}
): Promise<UnifiedZepherState> {
  const globalRulesDir = path.join(GLOBAL_ZEPHER_DIR, RULES_DIR);
  const localRulesDir = path.join(projectRoot, ZEPHER_DIR, RULES_DIR);

  const globalRules = options.projectOnly ? [] : loadRulesFromDir(globalRulesDir, 'global');
  const localRules = loadRulesFromDir(localRulesDir, 'local');

  // Merge rules: local overrides global with same id
  const ruleMap = new Map<string, Rule>();
  for (const r of globalRules) {
    ruleMap.set(r.id, r);
  }
  for (const r of localRules) {
    ruleMap.set(r.id, r); // local wins / overrides
  }

  // Sort by priority descending (higher number = higher priority), then title
  const mergedRules = Array.from(ruleMap.values()).sort((a, b) => {
    const pa = a.priority ?? 50;
    const pb = b.priority ?? 50;
    if (pb !== pa) return pb - pa;
    return a.title.localeCompare(b.title);
  });

  // Skills
  const globalSkillsDir = path.join(GLOBAL_ZEPHER_DIR, SKILLS_DIR);
  const localSkillsDir = path.join(projectRoot, ZEPHER_DIR, SKILLS_DIR);

  const globalSkills = options.projectOnly ? [] : loadSkillsFromDir(globalSkillsDir, 'global');
  const localSkills = loadSkillsFromDir(localSkillsDir, 'local');

  const skillMap = new Map<string, SkillMeta>();
  for (const s of globalSkills) {
    skillMap.set(s.name, s);
  }
  for (const s of localSkills) {
    skillMap.set(s.name, s); // local shadows global
  }
  const mergedSkills = Array.from(skillMap.values());

  // Hooks
  const globalHooksDir = path.join(GLOBAL_ZEPHER_DIR, HOOKS_DIR);
  const localHooksDir = path.join(projectRoot, ZEPHER_DIR, HOOKS_DIR);

  const globalHooks = options.projectOnly ? [] : loadHooksFromDir(globalHooksDir, 'global');
  const localHooks = loadHooksFromDir(localHooksDir, 'local');
  const mergedHooks = [...globalHooks, ...localHooks];

  // Project meta
  const projectName = path.basename(projectRoot);
  const project: ProjectMetadata = {
    name: projectName,
    root: projectRoot
  };

  return {
    project,
    rules: mergedRules,
    skills: mergedSkills,
    hooks: mergedHooks
  };
}
