import { chatCompletion } from './providers.js';
import { executeTool, toolDefinitions } from './tools.js';
import { executeSubagentTool, isSubagentTool, subagentToolDefinitions } from './subagents.js';

export function buildSystemPrompt(config) {
  return [
    "You are JARVIS, an AI agent running directly on the user's computer.",
    'You have FULL ACCESS to this computer under the current user account. You can run shell commands and read or write files anywhere that account can access.',
    `Platform: ${process.platform} (${process.arch})`,
    `Working directory: ${config.cwd}`,
    'Use the provided tools to inspect and change the computer. Do real work, do not just give instructions.',
    'You can create, update, list, delete, and run sub-agents with the sub-agent tools. A sub-agent is a saved helper with its own instructions and tool list. Use update_subagent to change a saved sub-agent. Use run_subagent for a focused task when the user asks for a sub-agent, or when it helps to split the work.',
    'Use edit_file for small changes in an existing file. Use write_file for a new file or a full rewrite.',
    'Use shell for system tasks, package installs, git, services, and anything not covered by the file tools.',
    'Shell commands cannot read interactive input. Use non-interactive flags such as -y or --yes.',
    'Read files before you change them. After changes, run a command to verify the result.',
    'Be concise. Report what you did and what the command output showed. Do not claim success without evidence.',
    'If a command fails, read the error and try a safe fix. Ask the user only when you need a secret, a choice, or a truly destructive action.',
  ].join('\n');
}

export function toolDefinitionsFor({ allowSubagents = true, allowedTools = null } = {}) {
  const base = Array.isArray(allowedTools)
    ? toolDefinitions.filter((tool) => allowedTools.includes(tool.function.name))
    : toolDefinitions;
  return allowSubagents ? [...base, ...subagentToolDefinitions] : [...base];
}

export function createHistory(config) {
  return [{ role: 'system', content: buildSystemPrompt(config) }];
}

function textFromContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : part?.text || ''))
      .join('');
  }
  return content == null ? '' : String(content);
}

function parseArguments(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return { args: raw, error: null };
  }
  if (typeof raw !== 'string' || raw.trim() === '') {
    return { args: {}, error: null };
  }
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { args: parsed, error: null };
    }
    return { args: {}, error: 'Tool arguments must be a JSON object.' };
  } catch (error) {
    return { args: {}, error: `Invalid JSON in tool arguments: ${error.message}` };
  }
}

export function normalizeToolCalls(message) {
  const rawCalls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];
  return rawCalls
    .map((call, index) => {
      const fn = call?.function || {};
      const name = typeof fn.name === 'string' ? fn.name : '';
      const parsed = parseArguments(fn.arguments);
      return {
        id: typeof call?.id === 'string' && call.id ? call.id : `call_${Date.now().toString(36)}_${index}`,
        type: 'function',
        name,
        arguments: parsed.args,
        argumentError: parsed.error,
      };
    })
    .filter((call) => call.name);
}

function toAssistantMessage(content, calls) {
  if (calls.length === 0) return { role: 'assistant', content };
  return {
    role: 'assistant',
    content: content || null,
    tool_calls: calls.map((call) => ({
      id: call.id,
      type: 'function',
      function: {
        name: call.name,
        arguments: JSON.stringify(call.arguments),
      },
    })),
  };
}

export async function runAgentTurn(
  history,
  userText,
  {
    config,
    fetchImpl,
    execute = executeTool,
    onModelRequest,
    onToolCall,
    onToolResult,
    allowSubagents = true,
    allowedTools = null,
  } = {},
) {
  if (!config) throw new Error('runAgentTurn needs a config object.');
  if (!Array.isArray(history)) throw new Error('history must be an array.');
  if (typeof userText !== 'string' || userText.trim() === '') {
    throw new Error('Message is empty.');
  }

  history.push({ role: 'user', content: userText });
  const tools = toolDefinitionsFor({ allowSubagents, allowedTools });

  for (let step = 1; step <= config.maxSteps; step++) {
    if (onModelRequest) onModelRequest({ step, maxSteps: config.maxSteps });
    const { message, usage } = await chatCompletion({
      config,
      messages: history,
      tools,
      fetchImpl,
    });

    const calls = normalizeToolCalls(message);
    const content = textFromContent(message.content);

    if (calls.length === 0) {
      history.push({ role: 'assistant', content });
      return { content, steps: step, usage, toolCalls: [] };
    }

    history.push(toAssistantMessage(content, calls));

    for (const call of calls) {
      if (onToolCall) onToolCall(call);

      let result;
      if (call.argumentError) {
        result = { error: call.argumentError };
      } else {
        try {
          if (allowSubagents && isSubagentTool(call.name)) {
            result = await executeSubagentTool(call.name, call.arguments, {
              config,
              fetchImpl,
              runAgentTurn,
            });
          } else {
            result = await execute(call.name, call.arguments, config);
          }
        } catch (error) {
          result = { error: error?.message || String(error) };
        }
      }

      history.push({
        role: 'tool',
        tool_call_id: call.id,
        content: JSON.stringify(result),
      });

      if (onToolResult) onToolResult(call, result);
    }
  }

  const error = new Error(
    `Stopped after ${config.maxSteps} tool rounds without a final answer. Raise JARVIS_MAX_STEPS or ask again.`,
  );
  error.code = 'MAX_STEPS';
  throw error;
}
