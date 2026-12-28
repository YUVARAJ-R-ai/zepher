import fs from 'fs';
import path from 'path';
import { AgentAdapter, UnifiedZepherState, AdapterOutput } from '@zepher/core';
import { formatHooksPrompt } from './common.js';

export const geminiAdapter: AgentAdapter = {
  id: 'gemini',
  name: 'Gemini / Antigravity',
  targetFiles: ['.gemini/rules/zepher-rules.md'],
  detect(projectRoot: string) {
    return fs.existsSync(path.join(projectRoot, '.gemini'));
  },
  compile(state: UnifiedZepherState): AdapterOutput {
    let content = `# Zepher Unified Rules for Antigravity / Gemini\n\n`;

    if (state.rules.length > 0) {
      content += `## Enforced Project Rules\n\n`;
      for (const rule of state.rules) {
        content += `### ${rule.title} (Scope: ${rule.scope})\n${rule.content.trim()}\n\n`;
      }
    }

    const hooksSection = formatHooksPrompt(state.hooks);
    if (hooksSection) {
      content += hooksSection + '\n';
    }

    if (state.skills.length > 0) {
      content += `## Project Skills & Workflows\n\n`;
      for (const skill of state.skills) {
        content += `- **${skill.name}**: ${skill.description}\n`;
      }
      content += '\n';
    }

    content += `## Zepher Context Integration\n`;
    content += `This project uses Zepher context infrastructure.\n`;
    content += `- Read .zepher/context/current.md for project state.\n`;
    content += `- Read .zepher/tasks/active/ for active task details.\n`;
    content += `- Read .zepher/decisions/ for architectural decisions (ADRs).\n`;

    return {
      files: [
        {
          path: '.gemini/rules/zepher-rules.md',
          content: content.trim() + '\n'
        }
      ]
    };
  }
};
