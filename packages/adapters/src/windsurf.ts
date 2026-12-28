import fs from 'fs';
import path from 'path';
import { AgentAdapter, UnifiedZepherState, AdapterOutput } from '@zepher/core';
import { formatHooksPrompt } from './common.js';

export const windsurfAdapter: AgentAdapter = {
  id: 'windsurf',
  name: 'Windsurf',
  targetFiles: ['.windsurfrules'],
  detect(projectRoot: string) {
    return fs.existsSync(path.join(projectRoot, '.windsurfrules')) ||
      fs.existsSync(path.join(projectRoot, '.codeium'));
  },
  compile(state: UnifiedZepherState): AdapterOutput {
    let content = `# Windsurf AI Rules\n\n`;

    if (state.rules.length > 0) {
      content += `## Project Instructions\n\n`;
      for (const rule of state.rules) {
        content += `- **${rule.title}**: ${rule.content.replace(/\n/g, ' ')}\n`;
      }
      content += '\n';
    }

    const hooksSection = formatHooksPrompt(state.hooks);
    if (hooksSection) {
      content += hooksSection + '\n';
    }

    if (state.skills.length > 0) {
      content += `## Available Skills\n\n`;
      for (const skill of state.skills) {
        content += `- **${skill.name}**: ${skill.description}\n`;
      }
      content += '\n';
    }

    content += `## Context Strategy\n`;
    content += `- Maintain context continuity using .zepher/ directory.\n`;
    content += `- Read .zepher/context/current.md for project overview.\n`;
    content += `- Follow active tasks in .zepher/tasks/active/.\n`;

    return {
      files: [
        {
          path: '.windsurfrules',
          content: content.trim() + '\n'
        }
      ]
    };
  }
};
