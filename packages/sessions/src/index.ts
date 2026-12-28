import fs from 'fs';
import path from 'path';
import { ZEPHER_DIR, HANDOFFS_DIR, TASKS_DIR, refuseSecrets, runGit, writeNewFile } from '@zepher/core';

export interface CreateHandoffOptions {
  objective?: string;
  notes?: string;
  completed?: string;
  blockers?: string;
  nextActions?: string;
}

export function createHandoff(projectRoot: string, options: CreateHandoffOptions = {}): string {
  refuseSecrets(options.objective, options.notes, options.completed, options.blockers, options.nextActions);

  const now = new Date();
  const dateStr = now.toISOString().replace(/[:.]/g, '-').substring(0, 16);

  // 1. Collect Git Info
  const list = (output: string | undefined): string => output ? output.split('\n').map(l => `- \`${l}\``).join('\n') : '';
  const branch = runGit(projectRoot, 'rev-parse', '--abbrev-ref', 'HEAD') || 'unknown';
  const recentCommits = list(runGit(projectRoot, 'log', '-n', '3', '--oneline'));
  const filesChanged = list(runGit(projectRoot, 'status', '--short'));

  // 2. Collect Active Tasks
  const activeTasksDir = path.join(projectRoot, ZEPHER_DIR, TASKS_DIR, 'active');
  const activeTasks: string[] = [];
  if (fs.existsSync(activeTasksDir)) {
    const taskFiles = fs.readdirSync(activeTasksDir).filter(f => f.endsWith('.md'));
    for (const file of taskFiles) {
      const content = fs.readFileSync(path.join(activeTasksDir, file), 'utf-8');
      const titleMatch = content.match(/^# Task:\s*(.+)$/m);
      const title = titleMatch ? titleMatch[1].trim() : file.replace(/\.md$/, '');
      activeTasks.push(`- **[${file.replace(/\.md$/, '')}]** ${title}`);
    }
  }

  // 3. Collect Blocked Tasks
  const blockedTasksDir = path.join(projectRoot, ZEPHER_DIR, TASKS_DIR, 'blocked');
  const blockedTasks: string[] = [];
  if (fs.existsSync(blockedTasksDir)) {
    const blockedFiles = fs.readdirSync(blockedTasksDir).filter(f => f.endsWith('.md'));
    for (const file of blockedFiles) {
      const content = fs.readFileSync(path.join(blockedTasksDir, file), 'utf-8');
      const titleMatch = content.match(/^# Task:\s*(.+)$/m);
      const title = titleMatch ? titleMatch[1].trim() : file.replace(/\.md$/, '');
      blockedTasks.push(`- **[${file.replace(/\.md$/, '')}]** ${title}`);
    }
  }

  // 4. Assemble content
  let content = `# Agent Handoff - ${dateStr}\n\n`;

  content += `## Objective\n${options.objective || '(Not specified)'}\n\n`;
  content += `## Completed\n${options.completed || '(Summarize work completed during this session)'}\n\n`;

  content += `## Current State\n`;
  content += `- **Branch**: \`${branch}\`\n`;
  if (recentCommits) {
    content += `- **Recent Commits**:\n${recentCommits}\n`;
  }
  content += '\n';

  content += `## Files Changed\n`;
  content += filesChanged ? `${filesChanged}\n\n` : `Working tree clean / no uncommitted changes\n\n`;

  content += `## Active Tasks\n`;
  content += activeTasks.length > 0 ? `${activeTasks.join('\n')}\n\n` : `None\n\n`;

  content += `## Blockers & Known Problems\n`;
  if (options.blockers) {
    content += `${options.blockers}\n\n`;
  } else if (blockedTasks.length > 0) {
    content += `${blockedTasks.join('\n')}\n\n`;
  } else {
    content += `None\n\n`;
  }

  content += `## Important Discoveries & Notes\n${options.notes || 'None'}\n\n`;

  content += `## Recommended Next Action\n`;
  if (options.nextActions) {
    content += `${options.nextActions}\n`;
  } else if (activeTasks.length > 0) {
    content += `Continue with highest priority active task: ${activeTasks[0].replace(/^- /, '')}\n`;
  } else {
    content += `Review project context and pick up next task.\n`;
  }

  return writeNewFile(path.join(projectRoot, ZEPHER_DIR, HANDOFFS_DIR), dateStr, '.md', () => content.trim() + '\n') + '.md';
}
