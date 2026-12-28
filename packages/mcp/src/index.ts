import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema, Tool } from '@modelcontextprotocol/sdk/types.js';
import { saveMemory, searchMemory } from '@zepher/memory';
import { generateContext } from '@zepher/context';
import { createTask, listTasks, completeTask, blockTask } from '@zepher/tasks';
import { createDecision, listDecisions } from '@zepher/decisions';
import { createHandoff } from '@zepher/sessions';
import { resolveUnifiedState, addRule, getVaultItemStatuses, getAssetStatuses } from '@zepher/core';
import { listAllSkills } from '@zepher/skills';
import { runSync } from '@zepher/adapters';
import { listWorkflows, getWorkflowProgress } from '@zepher/workflows';

export const server = new Server({ name: 'zepher', version: '0.4.0' }, { capabilities: { tools: {} } });

const TOOLS: Tool[] = [
  {
    name: 'zepher_project_context',
    description: 'Get composite project context summary including active memory, tasks, and conventions',
    inputSchema: { type: 'object', properties: { projectRoot: { type: 'string' } }, required: ['projectRoot'] }
  },
  {
    name: 'zepher_search_memory',
    description: 'Search persistent memory facts and architectural notes',
    inputSchema: { type: 'object', properties: { projectRoot: { type: 'string' }, query: { type: 'string' } }, required: ['projectRoot', 'query'] }
  },
  {
    name: 'zepher_write_memory',
    description: 'Save a persistent fact or lesson learned to memory',
    inputSchema: { type: 'object', properties: { type: { type: 'string', enum: ['project', 'architecture', 'conventions', 'constraints', 'lessons'] }, content: { type: 'string' }, projectRoot: { type: 'string' } }, required: ['type', 'content', 'projectRoot'] }
  },
  {
    name: 'zepher_task_create',
    description: 'Create a new project task in .zepher/tasks/active/',
    inputSchema: { type: 'object', properties: { projectRoot: { type: 'string' }, name: { type: 'string' } }, required: ['projectRoot', 'name'] }
  },
  {
    name: 'zepher_task_list',
    description: 'List active project tasks',
    inputSchema: { type: 'object', properties: { projectRoot: { type: 'string' } }, required: ['projectRoot'] }
  },
  {
    name: 'zepher_task_complete',
    description: 'Mark an active or blocked task as completed',
    inputSchema: { type: 'object', properties: { projectRoot: { type: 'string' }, taskId: { type: 'string' } }, required: ['projectRoot', 'taskId'] }
  },
  {
    name: 'zepher_task_block',
    description: 'Mark a task as blocked with an optional reason',
    inputSchema: { type: 'object', properties: { projectRoot: { type: 'string' }, taskId: { type: 'string' }, reason: { type: 'string' } }, required: ['projectRoot', 'taskId'] }
  },
  {
    name: 'zepher_decision_create',
    description: 'Record an Architectural Decision Record (ADR)',
    inputSchema: {
      type: 'object',
      properties: {
        projectRoot: { type: 'string' },
        title: { type: 'string' },
        status: { type: 'string', enum: ['Proposed', 'Accepted', 'Deprecated', 'Superseded'] },
        context: { type: 'string' },
        decision: { type: 'string' },
        alternatives: { type: 'string' },
        tradeoffs: { type: 'string' },
        consequences: { type: 'string' }
      },
      required: ['projectRoot', 'title']
    }
  },
  {
    name: 'zepher_decision_list',
    description: 'List recorded Architectural Decision Records (ADRs)',
    inputSchema: { type: 'object', properties: { projectRoot: { type: 'string' } }, required: ['projectRoot'] }
  },
  {
    name: 'zepher_generate_handoff',
    description: 'Generate an actionable handoff summary for the next agent session',
    inputSchema: { type: 'object', properties: { projectRoot: { type: 'string' } }, required: ['projectRoot'] }
  },
  {
    name: 'zepher_get_rules',
    description: 'Get all active engineering rules and constraints (with priorities and globs)',
    inputSchema: { type: 'object', properties: { projectRoot: { type: 'string' } }, required: ['projectRoot'] }
  },
  {
    name: 'zepher_add_rule',
    description: 'Register a new engineering rule or convention into Zepher',
    inputSchema: {
      type: 'object',
      properties: {
        projectRoot: { type: 'string' },
        content: { type: 'string' },
        title: { type: 'string' },
        priority: { type: 'number', description: 'Priority from 1-100 (default 50)' },
        tags: { type: 'array', items: { type: 'string' } },
        globs: { type: 'array', items: { type: 'string' }, description: 'File path globs (e.g. ["src/**/*.ts"])' },
        alwaysApply: { type: 'boolean' },
        global: { type: 'boolean', description: 'Save globally to ~/.zepher/rules' }
      },
      required: ['projectRoot', 'content']
    }
  },
  {
    name: 'zepher_list_skills',
    description: 'List all installed portable agent skills (global and local)',
    inputSchema: { type: 'object', properties: { projectRoot: { type: 'string' } }, required: ['projectRoot'] }
  },
  {
    name: 'zepher_sync',
    description: 'Trigger synchronization of Zepher rules/skills to vendor agent configs (.cursorrules, CLAUDE.md, etc.). Does not run the project\'s sync hooks: the user does that with `zepher sync`',
    inputSchema: {
      type: 'object',
      properties: {
        projectRoot: { type: 'string' },
        dryRun: { type: 'boolean' },
        force: { type: 'boolean' },
        adapter: { type: 'string' }
      },
      required: ['projectRoot']
    }
  },
  {
    name: 'zepher_vault_status',
    description: 'Show status (sealed/unsealed/dirty/sync) of tracked vault items. Never returns secret values',
    inputSchema: { type: 'object', properties: { projectRoot: { type: 'string' } }, required: ['projectRoot'] }
  },
  {
    name: 'zepher_asset_list',
    description: 'List assets in assets.lock.yaml with storage backend and whether the local blob exists',
    inputSchema: { type: 'object', properties: { projectRoot: { type: 'string' } }, required: ['projectRoot'] }
  },
  {
    name: 'zepher_get_workflow',
    description: 'Get a built-in workflow with its phases and progress (completed phases and next phase); without a name, list available workflows. Never runs validation commands',
    inputSchema: { type: 'object', properties: { projectRoot: { type: 'string' }, name: { type: 'string' } }, required: ['projectRoot'] }
  },
  {
    name: 'zepher_key_list',
    description: 'List names, age and allowed agents of the global keys and this project\'s keys. Never returns values',
    inputSchema: { type: 'object', properties: { projectRoot: { type: 'string' } }, required: ['projectRoot'] }
  },
  {
    name: 'zepher_key_status',
    description: 'Show whether the key manager is set up and unlocked. Never returns values',
    inputSchema: { type: 'object', properties: { projectRoot: { type: 'string' } }, required: ['projectRoot'] }
  },
  {
    name: 'zepher_run_with_keys',
    description: 'Run a program in the project with saved keys in its environment, if the user allowed this agent to use them. Returns only the exit code: output is thrown away because it could contain a key',
    inputSchema: {
      type: 'object',
      properties: {
        projectRoot: { type: 'string' },
        command: { type: 'array', items: { type: 'string' }, description: 'Program and arguments, no shell (e.g. ["npm", "test"])' },
        keys: { type: 'array', items: { type: 'string' }, description: 'Names of the keys it needs. Default: all keys of the project' },
        timeoutSeconds: { type: 'number', description: '1-600 (default 120)' }
      },
      required: ['projectRoot', 'command']
    }
  }
];

const isTextList = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every(x => typeof x === 'string');

/** Loaded on demand, so everything else keeps working when the keys package is broken or missing. */
async function callKeyTool(name: string, projectRoot: string, args: Record<string, unknown>): Promise<string> {
  let keys: typeof import('@zepher/keys');
  try {
    keys = await import('@zepher/keys');
  } catch {
    throw new Error('Keys unavailable: the key manager could not be loaded.');
  }
  try {
    if (name === 'zepher_key_status') {
      const { state, counts } = await keys.getStatus(projectRoot);
      return JSON.stringify({ state, counts }, null, 2);
    }
    if (name === 'zepher_key_list') {
      const id = keys.findProject(projectRoot)?.id ?? null;
      const list = keys.listKeys().keys.filter(k => k.scope === 'global' || k.projectId === id);
      return JSON.stringify(list.map(({ name: key, scope, ageDays, agents }) => ({ name: key, scope, ageDays, agents })), null, 2);
    }
    if (!isTextList(args.command)) throw new keys.KeyError('usage', 'command must be a list of texts, like ["npm", "test"].');
    if (args.keys !== undefined && !isTextList(args.keys)) throw new keys.KeyError('usage', 'keys must be a list of names.');
    const seconds = typeof args.timeoutSeconds === 'number' ? Math.min(600, Math.max(1, args.timeoutSeconds)) : 120;
    const agent = server.getClientVersion()?.name || 'unknown';
    const values = await keys.resolveValues({ folder: projectRoot, names: args.keys, agent });
    const { exitCode, signal, timedOut } = await keys.runWithValues(args.command, values, { cwd: projectRoot, output: 'ignore', timeoutMs: seconds * 1000 });
    return JSON.stringify({ exitCode, signal, timedOut, note: 'Output is not returned because it could contain a key.' }, null, 2);
  } catch (err: any) {
    if (String(err?.syscall).startsWith('spawn')) throw new Error('That program could not be started.');
    throw new Error(keys.toKeyError(err).message);
  }
}

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw new Error(`Unknown tool: ${name}`);
  if (!args || typeof args.projectRoot !== 'string') throw new Error('projectRoot is required');
  // String(undefined) would otherwise be written to disk as "undefined".
  for (const key of tool.inputSchema.required as string[]) {
    if (key !== 'command' && typeof args[key] !== 'string') throw new Error(`${key} is required`);
  }
  const { projectRoot } = args;

  try {
    switch (name) {
      case 'zepher_project_context':
        return { content: [{ type: 'text', text: generateContext(projectRoot) }] };
      case 'zepher_search_memory':
        return { content: [{ type: 'text', text: JSON.stringify(searchMemory(projectRoot, String(args.query))) }] };
      case 'zepher_write_memory':
        return { content: [{ type: 'text', text: saveMemory(projectRoot, String(args.type), String(args.content)) ? 'Saved' : 'Failed' }] };
      case 'zepher_task_create':
        return { content: [{ type: 'text', text: createTask(projectRoot, String(args.name)) }] };
      case 'zepher_task_list':
        return { content: [{ type: 'text', text: JSON.stringify(listTasks(projectRoot, 'active')) }] };
      case 'zepher_task_complete':
        return { content: [{ type: 'text', text: completeTask(projectRoot, String(args.taskId)) ? 'Completed' : 'Task not found' }] };
      case 'zepher_task_block':
        return { content: [{ type: 'text', text: blockTask(projectRoot, String(args.taskId), args.reason ? String(args.reason) : undefined) ? 'Blocked' : 'Task not found' }] };
      case 'zepher_decision_create': {
        const adrFile = createDecision(projectRoot, String(args.title), {
          status: args.status as any,
          context: args.context ? String(args.context) : undefined,
          decision: args.decision ? String(args.decision) : undefined,
          alternatives: args.alternatives ? String(args.alternatives) : undefined,
          tradeoffs: args.tradeoffs ? String(args.tradeoffs) : undefined,
          consequences: args.consequences ? String(args.consequences) : undefined
        });
        return { content: [{ type: 'text', text: adrFile }] };
      }
      case 'zepher_decision_list':
        return { content: [{ type: 'text', text: JSON.stringify(listDecisions(projectRoot), null, 2) }] };
      case 'zepher_generate_handoff':
        return { content: [{ type: 'text', text: createHandoff(projectRoot) }] };
      case 'zepher_get_rules': {
        const state = await resolveUnifiedState(projectRoot);
        return { content: [{ type: 'text', text: JSON.stringify(state.rules, null, 2) }] };
      }
      case 'zepher_add_rule': {
        const res = addRule({
          projectRoot,
          content: String(args.content),
          title: args.title ? String(args.title) : undefined,
          priority: typeof args.priority === 'number' ? args.priority : undefined,
          tags: Array.isArray(args.tags) ? (args.tags as string[]) : undefined,
          globs: Array.isArray(args.globs) ? (args.globs as string[]) : undefined,
          alwaysApply: typeof args.alwaysApply === 'boolean' ? args.alwaysApply : undefined,
          global: Boolean(args.global)
        });
        return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
      }
      case 'zepher_list_skills': {
        const skills = listAllSkills(projectRoot);
        return { content: [{ type: 'text', text: JSON.stringify(skills, null, 2) }] };
      }
      case 'zepher_sync': {
        const syncRes = await runSync(projectRoot, {
          dryRun: Boolean(args.dryRun),
          force: Boolean(args.force),
          skipHooks: true,
          adapter: args.adapter ? String(args.adapter) : undefined
        });
        return { content: [{ type: 'text', text: JSON.stringify(syncRes, null, 2) }] };
      }
      case 'zepher_vault_status':
        return { content: [{ type: 'text', text: JSON.stringify(getVaultItemStatuses(projectRoot), null, 2) }] };
      case 'zepher_asset_list':
        return { content: [{ type: 'text', text: JSON.stringify(getAssetStatuses(projectRoot), null, 2) }] };
      case 'zepher_get_workflow': {
        if (!args.name) return { content: [{ type: 'text', text: JSON.stringify(listWorkflows(), null, 2) }] };
        const progress = getWorkflowProgress(projectRoot, String(args.name));
        if (!progress) throw new Error(`Unknown workflow: ${args.name}`);
        return { content: [{ type: 'text', text: JSON.stringify(progress, null, 2) }] };
      }
      case 'zepher_key_list':
      case 'zepher_key_status':
      case 'zepher_run_with_keys':
        return { content: [{ type: 'text', text: await callKeyTool(name, projectRoot, args) }] };
      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  } catch (e: any) {
    return { isError: true, content: [{ type: 'text', text: `Error: ${e.message || e}` }] };
  }
});

export async function runServer() {
  console.log = console.error; // Stdout carries the protocol only.
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('Zepher MCP server running on stdio');
}
