import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { toolDefinitions } from './tools.js';

export const BASE_TOOL_NAMES = toolDefinitions.map((tool) => tool.function.name);
export const MAX_SUBAGENTS = 50;

const MAX_NAME_CHARS = 40;
const MAX_DESCRIPTION_CHARS = 400;
const MAX_INSTRUCTIONS_CHARS = 8000;
const MAX_MODEL_CHARS = 200;
const MAX_REPLY_CHARS = 20000;
const STORE_VERSION = 1;

export const subagentToolDefinitions = [
  {
    type: 'function',
    function: {
      name: 'create_subagent',
      description:
        'Create and save a reusable sub-agent with its own name, description, instructions, tool list, and optional model. The sub-agent is saved on disk and can be run later with run_subagent.',
      parameters: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'Short name for the sub-agent. Letters, numbers, "-" and "_" are kept; spaces become "-".',
          },
          description: {
            type: 'string',
            description: 'One sentence that says what the sub-agent does.',
          },
          instructions: {
            type: 'string',
            description: 'System instructions for the sub-agent. Say how it should work and what it should report.',
          },
          tools: {
            type: 'array',
            items: { type: 'string', enum: BASE_TOOL_NAMES },
            description: 'Tools the sub-agent may use. Defaults to all base tools: shell, read_file, write_file, list_dir.',
          },
          model: {
            type: 'string',
            description: 'Optional model name for the sub-agent. Defaults to the main agent model.',
          },
        },
        required: ['name', 'description', 'instructions'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_subagent',
      description:
        'Change a saved sub-agent. Give the sub-agent name and only the fields to change: description, instructions, tools, or model. Send an empty model string to use the main agent model again.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Name of the saved sub-agent to change.' },
          description: {
            type: 'string',
            description: 'New one-sentence description. Leave out to keep the current one.',
          },
          instructions: {
            type: 'string',
            description: 'New system instructions. Leave out to keep the current ones.',
          },
          tools: {
            type: 'array',
            items: { type: 'string', enum: BASE_TOOL_NAMES },
            description: 'New tool list. Leave out to keep the current tools.',
          },
          model: {
            type: 'string',
            description: 'New model name. Leave out to keep the current model. Send an empty string to clear it.',
          },
        },
        required: ['name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_subagents',
      description: 'List the saved sub-agents with their names, descriptions, tools, and models.',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_subagent',
      description: 'Delete a saved sub-agent by name.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Name of the sub-agent to delete.' },
        },
        required: ['name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_subagent',
      description:
        'Run a saved sub-agent on one task in a fresh conversation. The sub-agent uses only its own tools and returns its final reply. It cannot create or run other sub-agents.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Name of the saved sub-agent to run.' },
          task: { type: 'string', description: 'Clear task for the sub-agent, with all details it needs.' },
        },
        required: ['name', 'task'],
      },
    },
  },
];

export const SUBAGENT_TOOL_NAMES = subagentToolDefinitions.map((tool) => tool.function.name);
const SUBAGENT_TOOL_SET = new Set(SUBAGENT_TOOL_NAMES);

export function isSubagentTool(name) {
  return SUBAGENT_TOOL_SET.has(name);
}

export function subagentsPath(config) {
  if (config?.subagentsFile) return config.subagentsFile;
  return path.join(config?.homeDir || os.homedir(), '.jarvis', 'subagents.json');
}

export function slugifyName(input) {
  return String(input ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, MAX_NAME_CHARS);
}

function cleanText(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function normalizeTools(input) {
  if (input === undefined || input === null) return [...BASE_TOOL_NAMES];
  if (!Array.isArray(input)) throw new Error('tools must be a list of tool names.');
  const tools = [];
  for (const raw of input) {
    if (typeof raw !== 'string') throw new Error('tools must be a list of tool names.');
    const name = raw.trim().toLowerCase();
    if (!BASE_TOOL_NAMES.includes(name)) {
      throw new Error(`Unknown tool "${raw}". Allowed tools: ${BASE_TOOL_NAMES.join(', ')}.`);
    }
    if (!tools.includes(name)) tools.push(name);
  }
  if (tools.length === 0) throw new Error('A sub-agent needs at least one tool.');
  return tools;
}

function buildAgent(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Sub-agent details are missing.');
  }
  const rawName = typeof input.name === 'string' ? input.name.trim() : '';
  const name = slugifyName(rawName);
  if (!name) {
    throw new Error('Sub-agent name is required. Use letters, numbers, "-" or "_".');
  }
  const rawDescription = typeof input.description === 'string' ? input.description.trim() : '';
  if (!rawDescription) throw new Error('Sub-agent description is required.');
  if (rawDescription.length > MAX_DESCRIPTION_CHARS) {
    throw new Error(`Sub-agent description is too long (maximum ${MAX_DESCRIPTION_CHARS} characters).`);
  }
  const rawInstructions = typeof input.instructions === 'string' ? input.instructions.trim() : '';
  if (!rawInstructions) throw new Error('Sub-agent instructions are required.');
  if (rawInstructions.length > MAX_INSTRUCTIONS_CHARS) {
    throw new Error(`Sub-agent instructions are too long (maximum ${MAX_INSTRUCTIONS_CHARS} characters).`);
  }
  const tools = normalizeTools(input.tools);
  const rawModel = typeof input.model === 'string' ? input.model.trim() : '';
  if (rawModel.length > MAX_MODEL_CHARS) {
    throw new Error(`Sub-agent model name is too long (maximum ${MAX_MODEL_CHARS} characters).`);
  }

  return {
    name,
    description: cleanText(rawDescription, MAX_DESCRIPTION_CHARS),
    instructions: cleanText(rawInstructions, MAX_INSTRUCTIONS_CHARS),
    tools,
    model: rawModel,
  };
}

export function toPublicAgent(agent) {
  return {
    name: agent.name,
    description: agent.description,
    instructions: agent.instructions,
    tools: [...agent.tools],
    model: agent.model || null,
  };
}

export async function loadSubagents(config) {
  const file = subagentsPath(config);
  let raw;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw new Error(`Cannot read sub-agent file ${file}: ${error.message}`);
  }

  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error(`Sub-agent file is not valid JSON: ${file}. Fix or remove it.`);
  }

  const list = Array.isArray(data?.subagents) ? data.subagents : [];
  const agents = [];
  for (const item of list) {
    try {
      agents.push(buildAgent(item));
    } catch {
      // Skip broken entries, but keep the valid sub-agents.
    }
  }
  return agents;
}

export async function saveSubagents(config, agents) {
  const file = subagentsPath(config);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  const body = JSON.stringify({ version: STORE_VERSION, subagents: agents }, null, 2);
  await fs.writeFile(temp, `${body}\n`, 'utf8');
  await fs.rename(temp, file);
}

export async function createSubagent(config, input) {
  const agents = await loadSubagents(config);
  const agent = buildAgent(input);
  if (agents.some((item) => item.name === agent.name)) {
    throw new Error(`Sub-agent "${agent.name}" already exists. Delete it first, or use another name.`);
  }
  if (agents.length >= MAX_SUBAGENTS) {
    throw new Error(`You can save up to ${MAX_SUBAGENTS} sub-agents. Delete one first.`);
  }
  agents.push(agent);
  await saveSubagents(config, agents);
  return agent;
}

export async function updateSubagent(config, rawName, input) {
  const name = slugifyName(rawName);
  if (!name) throw new Error('Sub-agent name is required.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Sub-agent changes are missing.');
  }
  const has = (key) => Object.prototype.hasOwnProperty.call(input, key) && input[key] !== undefined;
  if (!['description', 'instructions', 'tools', 'model'].some(has)) {
    throw new Error('Give at least one field to change: description, instructions, tools, or model.');
  }
  const agents = await loadSubagents(config);
  const index = agents.findIndex((item) => item.name === name);
  if (index === -1) throw new Error(`Sub-agent "${name}" not found.`);
  const current = agents[index];
  const updated = buildAgent({
    name: current.name,
    description: has('description') ? input.description : current.description,
    instructions: has('instructions') ? input.instructions : current.instructions,
    tools: has('tools') ? input.tools : current.tools,
    model: has('model') ? (input.model === null ? '' : input.model) : current.model,
  });
  agents[index] = updated;
  await saveSubagents(config, agents);
  return updated;
}

export async function deleteSubagent(config, rawName) {
  const name = slugifyName(rawName);
  if (!name) throw new Error('Sub-agent name is required.');
  const agents = await loadSubagents(config);
  const index = agents.findIndex((item) => item.name === name);
  if (index === -1) throw new Error(`Sub-agent "${name}" not found.`);
  const [removed] = agents.splice(index, 1);
  await saveSubagents(config, agents);
  return removed;
}

export function buildSubagentSystemPrompt(agent, config) {
  return [
    `You are the JARVIS sub-agent "${agent.name}".`,
    `Role: ${agent.description}`,
    '',
    'Instructions:',
    agent.instructions,
    '',
    "You work directly on the user's computer with the same user permissions as the main agent.",
    `Platform: ${process.platform} (${process.arch})`,
    `Working directory: ${config.cwd}`,
    'Use only the provided tools to finish the task. Do not delegate to other agents.',
    'Shell commands cannot read interactive input. Use non-interactive flags such as -y or --yes.',
    'Read files before you change them. After changes, run a command to verify the result.',
    'Be concise. Report what you did and what the command output showed. Do not claim success without evidence.',
    'If a tool fails, read the error and try a safe fix. If you are blocked, say what you need.',
  ].join('\n');
}

export async function executeSubagentTool(name, args, { config, fetchImpl, runAgentTurn } = {}) {
  const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {};

  if (name === 'create_subagent') {
    try {
      const agent = await createSubagent(config, safeArgs);
      return { ok: true, agent: toPublicAgent(agent) };
    } catch (error) {
      return { error: error?.message || String(error) };
    }
  }

  if (name === 'update_subagent') {
    try {
      const agent = await updateSubagent(config, safeArgs.name, safeArgs);
      return { ok: true, agent: toPublicAgent(agent) };
    } catch (error) {
      return { error: error?.message || String(error) };
    }
  }

  if (name === 'list_subagents') {
    try {
      const agents = await loadSubagents(config);
      return {
        ok: true,
        count: agents.length,
        subagents: agents.map((agent) => ({
          name: agent.name,
          description: agent.description,
          tools: [...agent.tools],
          model: agent.model || null,
        })),
      };
    } catch (error) {
      return { error: error?.message || String(error) };
    }
  }

  if (name === 'delete_subagent') {
    try {
      const removed = await deleteSubagent(config, safeArgs.name);
      return { ok: true, deleted: removed.name };
    } catch (error) {
      return { error: error?.message || String(error) };
    }
  }

  if (name === 'run_subagent') {
    const agentName = slugifyName(safeArgs.name);
    const task = typeof safeArgs.task === 'string' ? safeArgs.task.trim() : '';
    if (!agentName) return { error: 'Sub-agent name is required.' };
    if (!task) return { error: 'task is required.' };

    let agents;
    try {
      agents = await loadSubagents(config);
    } catch (error) {
      return { error: error?.message || String(error) };
    }
    const agent = agents.find((item) => item.name === agentName);
    if (!agent) {
      const names = agents.map((item) => item.name).join(', ');
      return {
        error: `Sub-agent "${agentName}" not found. Saved sub-agents: ${names || 'none'}. Use list_subagents or create_subagent first.`,
      };
    }

    const subConfig = { ...config, model: agent.model || config.model };
    const subHistory = [
      { role: 'system', content: buildSubagentSystemPrompt(agent, subConfig) },
    ];
    const toolsUsed = [];

    try {
      const result = await runAgentTurn(subHistory, task, {
        config: subConfig,
        fetchImpl,
        allowSubagents: false,
        allowedTools: [...agent.tools],
        onToolCall(call) {
          toolsUsed.push(call.name);
        },
      });

      let reply = String(result?.content ?? '');
      let truncated = false;
      if (reply.length > MAX_REPLY_CHARS) {
        reply = reply.slice(0, MAX_REPLY_CHARS);
        truncated = true;
      }
      return {
        ok: true,
        agent: agent.name,
        model: subConfig.model,
        reply,
        steps: result?.steps ?? null,
        tools_used: toolsUsed,
        truncated,
      };
    } catch (error) {
      return {
        error: `Sub-agent "${agent.name}" failed: ${error?.message || String(error)}`,
        agent: agent.name,
        tools_used: toolsUsed,
      };
    }
  }

  return { error: `Unknown sub-agent tool "${name}".` };
}
