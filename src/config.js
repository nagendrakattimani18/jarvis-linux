import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const VERSION = '0.3.0';

const PROVIDERS = new Set(['local', 'api']);

function parseEnvFile(text) {
  const values = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2].trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    values[match[1]] = value;
  }
  return values;
}

export function loadDotEnv(filePath, env = process.env) {
  let text;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch {
    return;
  }
  for (const [key, value] of Object.entries(parseEnvFile(text))) {
    if (env[key] === undefined) env[key] = value;
  }
}

function readLimit(value, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function loadConfig({ env = process.env, cwd = process.cwd(), provider, model, maxSteps, requireApiKey = true } = {}) {
  const selected = String(provider || env.JARVIS_PROVIDER || 'local').trim().toLowerCase();
  if (!PROVIDERS.has(selected)) {
    throw new Error(`Unknown provider "${selected}". Use "local" or "api".`);
  }

  const workingDir = path.resolve(cwd);
  let baseUrl;
  let modelName;
  let apiKey;

  if (selected === 'local') {
    baseUrl = (env.JARVIS_LOCAL_BASE_URL || 'http://127.0.0.1:11434/v1').replace(/\/+$/, '');
    modelName = model || env.JARVIS_LOCAL_MODEL || 'qwen2.5-coder:7b';
    apiKey = env.JARVIS_LOCAL_API_KEY || '';
  } else {
    baseUrl = (env.JARVIS_API_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
    modelName = model || env.JARVIS_API_MODEL || 'gpt-4o-mini';
    apiKey = env.JARVIS_API_KEY || '';
    if (!apiKey && requireApiKey) {
      throw new Error('JARVIS_API_KEY is not set. Add it to .env or export it, or use --provider local.');
    }
  }

  const home = os.homedir();
  const subagentsEnv = env.JARVIS_SUBAGENTS_FILE ? String(env.JARVIS_SUBAGENTS_FILE).trim() : '';

  return {
    provider: selected,
    baseUrl,
    model: modelName,
    apiKey,
    cwd: workingDir,
    homeDir: home,
    subagentsFile: subagentsEnv
      ? path.resolve(workingDir, subagentsEnv)
      : path.join(home, '.jarvis', 'subagents.json'),
    maxSteps: readLimit(maxSteps ?? env.JARVIS_MAX_STEPS, 20, { min: 1, max: 50 }),
    requestTimeoutMs: readLimit(env.JARVIS_REQUEST_TIMEOUT_MS, 300000, { min: 1000, max: 3600000 }),
    commandTimeoutSeconds: readLimit(env.JARVIS_COMMAND_TIMEOUT_SECONDS, 120, { min: 1, max: 600 }),
    maxOutputChars: readLimit(env.JARVIS_MAX_OUTPUT_CHARS, 30000, { min: 1000, max: 1000000 }),
    maxFileChars: readLimit(env.JARVIS_MAX_FILE_CHARS, 200000, { min: 1000, max: 5000000 }),
  };
}
