import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const VERSION = '0.8.1';

const PROVIDERS = new Set(['local', 'api']);
const DEFAULT_MODELS = { local: 'qwen2.5-coder:7b', api: 'gpt-4o-mini' };
const MAX_MODEL_CHARS = 200;
const SETTINGS_VERSION = 1;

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

function badRequest(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

export function resolveSettingsFile({ env = process.env, cwd = process.cwd(), home = os.homedir() } = {}) {
  const custom = env.JARVIS_CONFIG_FILE ? String(env.JARVIS_CONFIG_FILE).trim() : '';
  return custom ? path.resolve(cwd, custom) : path.join(home, '.jarvis', 'config.json');
}

function readSavedSettings(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw new Error(`Cannot read settings file ${file}: ${error.message}`);
  }

  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error(`Settings file is not valid JSON: ${file}. Fix or remove it.`);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;

  const rawProvider = typeof data.provider === 'string' ? data.provider.trim().toLowerCase() : '';
  const provider = PROVIDERS.has(rawProvider) ? rawProvider : null;
  const models = {};
  for (const name of ['local', 'api']) {
    const value = typeof data.models?.[name] === 'string' ? data.models[name].trim() : '';
    if (value && value.length <= MAX_MODEL_CHARS) models[name] = value;
  }
  return { provider, models };
}

function backendFor(provider, modelName, env) {
  if (provider === 'local') {
    return {
      baseUrl: (env.JARVIS_LOCAL_BASE_URL || 'http://127.0.0.1:11434/v1').replace(/\/+$/, ''),
      model: modelName,
      apiKey: env.JARVIS_LOCAL_API_KEY || '',
    };
  }
  return {
    baseUrl: (env.JARVIS_API_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, ''),
    model: modelName,
    apiKey: env.JARVIS_API_KEY || '',
  };
}

export function loadConfig({ env = process.env, cwd = process.cwd(), provider, model, maxSteps, requireApiKey = true } = {}) {
  const workingDir = path.resolve(cwd);
  const settingsFile = resolveSettingsFile({ env, cwd: workingDir });
  const saved = readSavedSettings(settingsFile);

  // Precedence: command-line options, then environment variables, then the saved settings file, then defaults.
  const selected = String(provider || env.JARVIS_PROVIDER || saved?.provider || 'local').trim().toLowerCase();
  if (!PROVIDERS.has(selected)) {
    throw new Error(`Unknown provider "${selected}". Use "local" or "api".`);
  }

  const models = {
    local: env.JARVIS_LOCAL_MODEL || saved?.models?.local || DEFAULT_MODELS.local,
    api: env.JARVIS_API_MODEL || saved?.models?.api || DEFAULT_MODELS.api,
  };
  if (model) models[selected] = model;

  const backend = backendFor(selected, models[selected], env);
  if (selected === 'api' && !backend.apiKey && requireApiKey) {
    throw new Error('JARVIS_API_KEY is not set. Add it to .env or export it, or use --provider local.');
  }

  const home = os.homedir();
  const subagentsEnv = env.JARVIS_SUBAGENTS_FILE ? String(env.JARVIS_SUBAGENTS_FILE).trim() : '';

  return {
    provider: selected,
    baseUrl: backend.baseUrl,
    model: backend.model,
    models,
    apiKey: backend.apiKey,
    cwd: workingDir,
    homeDir: home,
    settingsFile,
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

export async function saveSettings(config, input, env = process.env) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw badRequest('Settings are missing.');
  }

  const selected = typeof input.provider === 'string' ? input.provider.trim().toLowerCase() : '';
  if (!PROVIDERS.has(selected)) {
    throw badRequest('Provider must be "local" or "api".');
  }

  const modelName = typeof input.model === 'string' ? input.model.trim() : '';
  if (!modelName) throw badRequest('Model is required.');
  if (modelName.length > MAX_MODEL_CHARS) {
    throw badRequest(`Model name is too long (maximum ${MAX_MODEL_CHARS} characters).`);
  }

  const file = config.settingsFile || resolveSettingsFile({ env, cwd: config.cwd });
  let existing = { provider: null, models: {} };
  try {
    existing = readSavedSettings(file) || existing;
  } catch (error) {
    throw badRequest(error.message);
  }

  const savedModels = {
    local: existing.models.local || DEFAULT_MODELS.local,
    api: existing.models.api || DEFAULT_MODELS.api,
  };
  savedModels[selected] = modelName;
  const saved = {
    version: SETTINGS_VERSION,
    provider: selected,
    models: savedModels,
  };

  // Use the same precedence as loadConfig so the live values match the next start.
  // Check these before the write so a rejected save does not change the file.
  const effectiveProvider = String(env.JARVIS_PROVIDER || saved.provider).trim().toLowerCase();
  if (!PROVIDERS.has(effectiveProvider)) {
    throw badRequest(`Unknown provider "${effectiveProvider}". Use "local" or "api".`);
  }
  const models = {
    local: env.JARVIS_LOCAL_MODEL || saved.models.local || DEFAULT_MODELS.local,
    api: env.JARVIS_API_MODEL || saved.models.api || DEFAULT_MODELS.api,
  };
  const backend = backendFor(effectiveProvider, models[effectiveProvider], env);
  if ((selected === 'api' || effectiveProvider === 'api') && !String(env.JARVIS_API_KEY || '').trim()) {
    throw badRequest('JARVIS_API_KEY is not set. Add it to .env or export it, then try again.');
  }

  try {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    await fs.promises.writeFile(temp, `${JSON.stringify(saved, null, 2)}\n`, 'utf8');
    await fs.promises.rename(temp, file);
  } catch (error) {
    const wrapped = new Error(`Cannot save settings to ${file}: ${error.message}`);
    wrapped.status = 500;
    throw wrapped;
  }

  return {
    file,
    saved,
    config: {
      provider: effectiveProvider,
      model: backend.models,
      models,
      baseUrl: backend.baseUrl,
      apiKey: backend.apiKey,
      settingsFile: file,
    },
  };
}
