import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

export const VERSION = '0.8.1';
export const DEFAULT_LOCAL_BASE_URL = 'http://127.0.0.1:11434/v1';
export const DEFAULT_API_BASE_URL = 'https://api.openai.com/v1';
export const DEFAULT_LOCAL_MODEL = 'qwen2.5-coder:7b';
export const DEFAULT_API_MODEL = 'gpt-4o-mini';
export const DEFAULT_MAX_STEPS = 20;
export const DEFAULT_REQUEST_TIMEOUT_MS = 300000;
export const DEFAULT_COMMAND_TIMEOUT_SECONDS = 120;
export const DEFAULT_MAX_OUTPUT_CHARS = 30000;
export const DEFAULT_MAX_FILE_CHARS = 200000;

export class ConfigError extends Error {}

function parseIntEnv(env, name, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ConfigError(`${name} must be a whole number from ${min} to ${max}.`);
  }
  return value;
}

export function loadDotEnv(filePath, env = process.env) {
  let text;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch {
    return;
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1];
    if (env[key] !== undefined) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    env[key] = value;
  }
}

export function getConfigFile(env = process.env, cwd = process.cwd()) {
  const raw = env.JARVIS_CONFIG_FILE;
  if (raw && raw.trim()) {
    const value = raw.trim();
    return path.isAbsolute(value) ? value : path.resolve(cwd, value);
  }
  return path.join(os.homedir(), '.jarvis', 'config.json');
}

export function readSavedConfig(env = process.env, cwd = process.cwd()) {
  const file = getConfigFile(env, cwd);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return { provider: null, models: {}, file };
  }
  try {
    const data = JSON.parse(text);
    const models = {};
    if (data && typeof data.models === 'object' && data.models !== null) {
      for (const key of ['local', 'api']) {
        if (typeof data.models[key] === 'string' && data.models[key].trim()) {
          models[key] = data.models[key].trim();
        }
      }
    }
    return {
      provider: data && (data.provider === 'local' || data.provider === 'api') ? data.provider : null,
      models,
      file,
    };
  } catch {
    return { provider: null, models: {}, file };
  }
}

export function writeSavedConfig({ provider, models }, env = process.env, cwd = process.cwd()) {
  const file = getConfigFile(env, cwd);
  const data = {
    version: 1,
    provider,
    models: {
      local: models.local,
      api: models.api,
    },
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(temp, file);
  return file;
}

export function loadConfig({ env = process.env, cwd = process.cwd(), provider: providerOverride, model: modelOverride, maxSteps: maxStepsOverride, requireApiKey = true } = {}) {
  const saved = readSavedConfig(env, cwd);

  const providerRaw = (providerOverride ?? (env.JARVIS_PROVIDER || saved.provider || 'local')).toLowerCase();
  if (providerRaw !== 'local' && providerRaw !== 'api') {
    throw new ConfigError('JARVIS_PROVIDER must be "local" or "api".');
  }
  const provider = providerRaw;

  const localBaseUrl = (env.JARVIS_LOCAL_BASE_URL || DEFAULT_LOCAL_BASE_URL).replace(/\/+$/, '');
  const apiBaseUrl = (env.JARVIS_API_BASE_URL || DEFAULT_API_BASE_URL).replace(/\/+$/, '');
  const localModel = env.JARVIS_LOCAL_MODEL || saved.models.local || DEFAULT_LOCAL_MODEL;
  const apiModel = env.JARVIS_API_MODEL || saved.models.api || DEFAULT_API_MODEL;
  const apiKey = env.JARVIS_API_KEY || '';

  if (requireApiKey && provider === 'api' && !apiKey) {
    throw new ConfigError('JARVIS_API_KEY is not set. Set it, or use provider "local".');
  }

  const modelDefault = provider === 'local' ? localModel : apiModel;
  const model = modelOverride && modelOverride.trim() ? modelOverride.trim() : modelDefault;

  return {
    provider,
    model,
    models: { local: localModel, api: apiModel },
    configFile: saved.file,
    baseUrl: provider === 'local' ? localBaseUrl : apiBaseUrl,
    apiKey: provider === 'local' ? env.JARVIS_LOCAL_API_KEY || '' : apiKey,
    cwd,
    maxSteps: maxStepsOverride ? parseIntEnv({ JARVIS_MAX_STEPS: maxStepsOverride }, 'JARVIS_MAX_STEPS', DEFAULT_MAX_STEPS, { min: 1, max: 100 }) : parseIntEnv(env, 'JARVIS_MAX_STEPS', DEFAULT_MAX_STEPS, { min: 1, max: 100 }),
    requestTimeoutMs: parseIntEnv(env, 'JARVIS_REQUEST_TIMEOUT_MS', DEFAULT_REQUEST_TIMEOUT_MS, { min: 1000, max: 3600000 }),
    commandTimeoutSeconds: parseIntEnv(env, 'JARVIS_COMMAND_TIMEOUT_SECONDS', DEFAULT_COMMAND_TIMEOUT_SECONDS, { min: 1, max: 600 }),
    maxOutputChars: parseIntEnv(env, 'JARVIS_MAX_OUTPUT_CHARS', DEFAULT_MAX_OUTPUT_CHARS, { min: 100, max: 10000000 }),
    maxFileChars: parseIntEnv(env, 'JARVIS_MAX_FILE_CHARS', DEFAULT_MAX_FILE_CHARS, { min: 100, max: 10000000 }),
  };
}
