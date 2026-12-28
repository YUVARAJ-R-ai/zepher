import fs from 'fs';
import path from 'path';
import { AgentAdapter, UnifiedZepherState, AdapterOutput } from '@zepher/core';
import { formatHooksPrompt } from './common.js';

export const claudeAdapter: AgentAdapter = {
  id: 'claude',
  name: 'Claude Code',
  targetFiles: ['CLAUDE.md', '.mcp.json'],
  detect(projectRoot: string) {
    return fs.existsSync(path.join(projectRoot, 'CLAUDE.md')) ||
      fs.existsSync(path.join(projectRoot, '.claude')) ||
      fs.existsSync(path.join(projectRoot, '.mcp.json'));
  },
  compile(state: UnifiedZepherState): AdapterOutput {
    let content = `@AGENTS.md\n\n# CLAUDE.md — Instructions for Claude Code\n\n`;

    if (state.rules.length > 0) {
      content += `## Project Rules & Constraints\n\n`;
      for (const rule of state.rules) {
        content += `### ${rule.title} (Priority: ${rule.priority ?? 50})\n`;
        content += `${rule.content.trim()}\n\n`;
      }
    }

    const hooksSection = formatHooksPrompt(state.hooks);
    if (hooksSection) {
      content += hooksSection + '\n';
    }

    if (state.skills.length > 0) {
      content += `## Available Zepher Skills\n\n`;
      for (const skill of state.skills) {
        content += `- **${skill.name}**: ${skill.description}\n`;
      }
      content += '\n';
    }

    content += `## Workflow Guidelines\n`;
    content += `- Before non-trivial work, consult .zepher/context/current.md\n`;
    content += `- Check .zepher/tasks/active/ for the current objective\n`;
    content += `- Check .zepher/decisions/ before suggesting major architectural changes\n`;
    content += `- After substantial discoveries or conventions, update .zepher/memory/\n`;

    return {
      files: [
        {
          path: 'CLAUDE.md',
          content: content.trim() + '\n'
        }
      ],
      jsonMerges: [
        {
          path: '.mcp.json',
          patch: {
            mcpServers: {
              zepher: {
                command: 'zepher',
                args: ['mcp']
              }
            }
          }
        }
      ]
    };
  }
};
