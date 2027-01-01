import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const VERSION = '0.8.1';

const PROVIDERS = new Set(['local', 'api']);
const DEFAULT_MODELS = { local: 'qwen2.5-coder:7b', api: 'gpt-4o-mini' };
const DEFAULT_BASE_URLS = { local: 'http://127.0.0.1:11434/v1', api: 'https://api.openai.com/v1' };
const MAX_MODEL_CHARS = 200;
const MAX_URL_CHARS = 2000;
const MAX_API_KEY_CHARS = 4096;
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

function validateProviderProfile(input) {
  const name = typeof input?.name === 'string' ? input.name.trim() : '';
  const baseUrl = typeof input?.baseUrl === 'string' ? input.baseUrl.trim() : '';
  const model = typeof input?.model === 'string' ? input.model.trim() : '';
  const apiKey = typeof input?.apiKey === 'string' ? input.apiKey.trim() : '';
  if (!name || name.length > 80) throw badRequest('Provider name is required and must be 80 characters or fewer.');
  if (!model || model.length > MAX_MODEL_CHARS) throw badRequest('A valid model name is required (maximum 200 characters).');
  if (!baseUrl || baseUrl.length > MAX_URL_CHARS) throw badRequest('A valid base URL is required (maximum 2000 characters).');
  try {
    const parsed = new URL(baseUrl);
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error();
  } catch {
    throw badRequest('Base URL must be a valid http:// or https:// URL.');
  }
  if (apiKey.length > MAX_API_KEY_CHARS) throw badRequest('API key is too long.');
  const models = Array.isArray(input.models)
    ? [...new Set(input.models.filter((value) => typeof value === 'string').map((value) => value.trim()).filter(Boolean))]
    : [];
  return { name, baseUrl: baseUrl.replace(/\/+$/, ''), model, apiKey, models };
}

async function writeSavedSettings(file, saved) {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  await fs.promises.writeFile(temp, `${JSON.stringify(saved, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  await fs.promises.chmod(temp, 0o600);
  await fs.promises.rename(temp, file);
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
  const baseUrls = {};
  const apiKeys = {};
  const limits = {};
  for (const name of ['local', 'api']) {
    const value = typeof data.models?.[name] === 'string' ? data.models[name].trim() : '';
    if (value && value.length <= MAX_MODEL_CHARS) models[name] = value;
    const baseUrl = typeof data.baseUrls?.[name] === 'string' ? data.baseUrls[name].trim() : '';
    if (baseUrl && baseUrl.length <= MAX_URL_CHARS) baseUrls[name] = baseUrl.replace(/\/+$/, '');
    const apiKey = typeof data.apiKeys?.[name] === 'string' ? data.apiKeys[name].trim() : '';
    if (apiKey && apiKey.length <= MAX_API_KEY_CHARS) apiKeys[name] = apiKey;
  }
  for (const [name, range] of Object.entries({
    maxSteps: { min: 1, max: 50 },
    requestTimeoutMs: { min: 1000, max: 3600000 },
    commandTimeoutSeconds: { min: 1, max: 600 },
    maxOutputChars: { min: 1000, max: 1000000 },
    maxFileChars: { min: 1000, max: 5000000 },
  })) {
    if (data.limits && data.limits[name] !== undefined) {
      const parsed = data.limits[name];
      if (Number.isInteger(parsed)) limits[name] = Math.min(range.max, Math.max(range.min, parsed));
    }
  }
  const savedCwd = typeof data.cwd === 'string' && data.cwd.trim() ? data.cwd.trim() : null;
  const customProviders = Array.isArray(data.customProviders)
    ? data.customProviders.filter((item) =>
        item && typeof item.id === 'string' && typeof item.name === 'string' &&
        typeof item.baseUrl === 'string' && typeof item.model === 'string' &&
        typeof item.apiKey === 'string',
      ).map((item) => ({
        id: item.id,
        name: item.name.slice(0, 80),
        baseUrl: item.baseUrl.slice(0, MAX_URL_CHARS).replace(/\/+$/, ''),
        model: item.model.slice(0, MAX_MODEL_CHARS),
        apiKey: item.apiKey.slice(0, MAX_API_KEY_CHARS),
        models: Array.isArray(item.models)
          ? item.models.filter((model) => typeof model === 'string' && model.length <= MAX_MODEL_CHARS).slice(0, 1000)
          : [],
      }))
    : [];
  const providerPreset = typeof data.providerPreset === 'string' ? data.providerPreset.slice(0, 100) : '';
  return { provider, models, baseUrls, apiKeys, limits, cwd: savedCwd, customProviders, providerPreset };
}

function backendFor(provider, modelName, env, saved = null) {
  if (provider === 'local') {
    return {
      baseUrl: (env.JARVIS_LOCAL_BASE_URL || saved?.baseUrls?.local || DEFAULT_BASE_URLS.local).replace(/\/+$/, ''),
      model: modelName,
      apiKey: env.JARVIS_LOCAL_API_KEY || saved?.apiKeys?.local || '',
    };
  }
  if (saved?.providerPreset?.startsWith('custom:')) {
    const custom = saved.customProviders?.find((item) => `custom:${item.id}` === saved.providerPreset);
    if (custom) {
      return {
        baseUrl: (env.JARVIS_API_BASE_URL || custom.baseUrl).replace(/\/+$/, ''),
        model: env.JARVIS_API_MODEL || custom.model,
        apiKey: env.JARVIS_API_KEY || custom.apiKey,
      };
    }
  }
  return {
    baseUrl: (env.JARVIS_API_BASE_URL || saved?.baseUrls?.api || DEFAULT_BASE_URLS.api).replace(/\/+$/, ''),
    model: modelName,
    apiKey: env.JARVIS_API_KEY || saved?.apiKeys?.api || '',
  };
}

export function loadConfig({ env = process.env, cwd = process.cwd(), provider, model, maxSteps, requireApiKey = true } = {}) {
  const initialCwd = path.resolve(cwd);
  const settingsFile = resolveSettingsFile({ env, cwd: initialCwd });
  const saved = readSavedSettings(settingsFile);
  const workingDir = path.resolve(saved?.cwd || initialCwd);

  // Precedence: command-line options, then environment variables, then the saved settings file, then defaults.
  const selected = String(provider || env.JARVIS_PROVIDER || saved?.provider || 'local').trim().toLowerCase();
  if (!PROVIDERS.has(selected)) {
    throw new Error(`Unknown provider "${selected}". Use "local" or "api".`);
  }

  const selectedCustom = saved?.providerPreset?.startsWith('custom:')
    ? saved.customProviders?.find((item) => `custom:${item.id}` === saved.providerPreset)
    : null;
  const models = {
    local: env.JARVIS_LOCAL_MODEL || saved?.models?.local || DEFAULT_MODELS.local,
    api: env.JARVIS_API_MODEL || selectedCustom?.model || saved?.models?.api || DEFAULT_MODELS.api,
  };
  if (model) models[selected] = model;

  const backend = backendFor(selected, models[selected], env, saved);
  const savedLimits = saved?.limits || {};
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
    providerPreset: saved?.providerPreset || (selected === 'local' ? 'ollama' : 'openai'),
    customProviders: saved?.customProviders || [],
    subagentsFile: subagentsEnv
      ? path.resolve(workingDir, subagentsEnv)
      : path.join(home, '.jarvis', 'subagents.json'),
    maxSteps: readLimit(maxSteps ?? env.JARVIS_MAX_STEPS ?? savedLimits.maxSteps, 20, { min: 1, max: 50 }),
    requestTimeoutMs: readLimit(env.JARVIS_REQUEST_TIMEOUT_MS ?? savedLimits.requestTimeoutMs, 300000, { min: 1000, max: 3600000 }),
    commandTimeoutSeconds: readLimit(env.JARVIS_COMMAND_TIMEOUT_SECONDS ?? savedLimits.commandTimeoutSeconds, 120, { min: 1, max: 600 }),
    maxOutputChars: readLimit(env.JARVIS_MAX_OUTPUT_CHARS ?? savedLimits.maxOutputChars, 30000, { min: 1000, max: 1000000 }),
    maxFileChars: readLimit(env.JARVIS_MAX_FILE_CHARS ?? savedLimits.maxFileChars, 200000, { min: 1000, max: 5000000 }),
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

  const baseUrlInput = typeof input.baseUrl === 'string' ? input.baseUrl.trim() : '';
  const apiKeyInput = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  const cwdInput = typeof input.cwd === 'string' ? input.cwd.trim() : '';
  if (cwdInput.length > 2000) throw badRequest('Working folder path is too long.');
  if (baseUrlInput) {
    if (baseUrlInput.length > MAX_URL_CHARS) {
      throw badRequest(`Base URL is too long (maximum ${MAX_URL_CHARS} characters).`);
    }
    try {
      const parsed = new URL(baseUrlInput);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error();
    } catch {
      throw badRequest('Base URL must be a valid http:// or https:// URL.');
    }
  }
  if (apiKeyInput.length > MAX_API_KEY_CHARS) {
    throw badRequest(`API key is too long (maximum ${MAX_API_KEY_CHARS} characters).`);
  }

  const limitRanges = {
    maxSteps: { min: 1, max: 50 },
    requestTimeoutMs: { min: 1000, max: 3600000 },
    commandTimeoutSeconds: { min: 1, max: 600 },
    maxOutputChars: { min: 1000, max: 1000000 },
    maxFileChars: { min: 1000, max: 5000000 },
  };
  const limits = {};
  for (const [name, range] of Object.entries(limitRanges)) {
    if (input[name] === undefined || input[name] === null || input[name] === '') continue;
    const parsed = typeof input[name] === 'number' ? input[name] : Number(input[name]);
    if (!Number.isInteger(parsed) || parsed < range.min || parsed > range.max) {
      throw badRequest(`${name} must be a whole number from ${range.min} to ${range.max}.`);
    }
    limits[name] = parsed;
  }

  const file = config.settingsFile || resolveSettingsFile({ env, cwd: config.cwd });
  let existing = {
    provider: null,
    models: {},
    baseUrls: {},
    apiKeys: {},
    limits: {},
    cwd: null,
    customProviders: [],
    providerPreset: '',
  };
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
  const savedBaseUrls = { ...(existing.baseUrls || {}) };
  const savedApiKeys = { ...(existing.apiKeys || {}) };
  if (baseUrlInput) savedBaseUrls[selected] = baseUrlInput.replace(/\/+$/, '');
  if (apiKeyInput) savedApiKeys[selected] = apiKeyInput;
  if (input.removeApiKey === true) delete savedApiKeys[selected];
  const savedLimits = { ...(existing.limits || {}), ...limits };
  const savedCwd = cwdInput ? path.resolve(config.cwd || process.cwd(), cwdInput) : (existing.cwd || config.cwd);
  if (cwdInput) {
    let workingDirectory;
    try {
      workingDirectory = await fs.promises.stat(savedCwd);
    } catch (error) {
      throw badRequest(`Working folder does not exist or cannot be accessed: ${savedCwd}`);
    }
    if (!workingDirectory.isDirectory()) throw badRequest(`Working folder is not a directory: ${savedCwd}`);
  }
  const providerPreset = typeof input.providerPreset === 'string' && input.providerPreset.trim()
    ? input.providerPreset.trim().slice(0, 100)
    : (selected === 'local' ? 'ollama' : 'openai');
  const customProviders = [...(existing.customProviders || [])];
  if (providerPreset.startsWith('custom:')) {
    const id = providerPreset.slice('custom:'.length);
    const index = customProviders.findIndex((item) => item.id === id);
    if (index < 0) throw badRequest('The selected custom provider no longer exists.');
    const current = customProviders[index];
    const updated = validateProviderProfile({
      ...current,
      name: current.name,
      baseUrl: baseUrlInput || current.baseUrl,
      model: modelName,
      apiKey: input.removeApiKey === true ? '' : apiKeyInput || current.apiKey,
      models: current.models,
    });
    customProviders[index] = { id, ...updated };
  }
  const saved = {
    version: SETTINGS_VERSION,
    provider: selected,
    models: savedModels,
    baseUrls: savedBaseUrls,
    apiKeys: savedApiKeys,
    limits: savedLimits,
    providerPreset,
    customProviders,
    ...(savedCwd ? { cwd: savedCwd } : {}),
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
  if (providerPreset.startsWith('custom:')) {
    const custom = customProviders.find((item) => `custom:${item.id}` === providerPreset);
    if (custom && selected === 'api') models.api = custom.model;
  }
  const backend = backendFor(effectiveProvider, models[effectiveProvider], env, saved);
  if ((selected === 'api' || effectiveProvider === 'api') && !backend.apiKey) {
    throw badRequest('JARVIS_API_KEY is not set. Add it to .env or export it, then try again.');
  }

  try {
    await writeSavedSettings(file, saved);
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
      model: backend.model,
      models,
      baseUrl: backend.baseUrl,
      apiKey: backend.apiKey,
      settingsFile: file,
      providerPreset,
      customProviders,
      cwd: savedCwd,
      maxSteps: readLimit(env.JARVIS_MAX_STEPS ?? savedLimits.maxSteps, 20, { min: 1, max: 50 }),
      requestTimeoutMs: readLimit(env.JARVIS_REQUEST_TIMEOUT_MS ?? savedLimits.requestTimeoutMs, 300000, { min: 1000, max: 3600000 }),
      commandTimeoutSeconds: readLimit(env.JARVIS_COMMAND_TIMEOUT_SECONDS ?? savedLimits.commandTimeoutSeconds, 120, { min: 1, max: 600 }),
      maxOutputChars: readLimit(env.JARVIS_MAX_OUTPUT_CHARS ?? savedLimits.maxOutputChars, 30000, { min: 1000, max: 1000000 }),
      maxFileChars: readLimit(env.JARVIS_MAX_FILE_CHARS ?? savedLimits.maxFileChars, 200000, { min: 1000, max: 5000000 }),
    },
  };
}

export async function saveCustomProvider(config, input, env = process.env) {
  const provider = validateProviderProfile(input);
  const file = config.settingsFile || resolveSettingsFile({ env, cwd: config.cwd });
  let existing = readSavedSettings(file) || {
    provider: config.provider,
    models: {},
    baseUrls: {},
    apiKeys: {},
    limits: {},
    customProviders: [],
    providerPreset: '',
    cwd: config.cwd,
  };
  if (existing.customProviders.some((item) => item.name.toLowerCase() === provider.name.toLowerCase())) {
    throw badRequest(`A provider named "${provider.name}" already exists.`);
  }
  const savedProvider = { id: randomUUID(), ...provider };
  const saved = { ...existing, customProviders: [...existing.customProviders, savedProvider] };
  try {
    await writeSavedSettings(file, saved);
  } catch (error) {
    const wrapped = new Error(`Cannot save settings to ${file}: ${error.message}`);
    wrapped.status = 500;
    throw wrapped;
  }
  return {
    provider: {
      id: savedProvider.id,
      name: savedProvider.name,
      baseUrl: savedProvider.baseUrl,
      model: savedProvider.model,
      models: savedProvider.models,
      apiKeyConfigured: Boolean(savedProvider.apiKey),
    },
    customProviders: saved.customProviders.map(({ id, name, baseUrl, model, models, apiKey }) => ({
      id,
      name,
      baseUrl,
      model,
      models,
      apiKeyConfigured: Boolean(apiKey),
    })),
  };
}

export async function deleteCustomProvider(config, id, env = process.env) {
  const file = config.settingsFile || resolveSettingsFile({ env, cwd: config.cwd });
  let saved;
  try {
    saved = readSavedSettings(file);
  } catch (error) {
    throw badRequest(error.message);
  }
  const customProviders = saved?.customProviders || [];
  if (!customProviders.some((item) => item.id === id)) throw badRequest('Custom provider not found.');
  saved.customProviders = customProviders.filter((item) => item.id !== id);
  if (saved.providerPreset === `custom:${id}`) {
    saved.providerPreset = saved.provider === 'local' ? 'ollama' : 'openai';
  }
  try {
    await writeSavedSettings(file, saved);
  } catch (error) {
    const wrapped = new Error(`Cannot save settings to ${file}: ${error.message}`);
    wrapped.status = 500;
    throw wrapped;
  }
  return saved;
}
