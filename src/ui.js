import http from 'node:http';
import fs from 'node:fs/promises';
import { VERSION, deleteCustomProvider, loadConfig, saveCustomProvider, saveSettings } from './config.js';
import { createHistory, runAgentTurn, toolDefinitionsFor } from './agent.js';
import { runDoctor } from './doctor.js';
import {
  createSubagent,
  deleteSubagent,
  loadSubagents,
  toPublicAgent,
  updateSubagent,
} from './subagents.js';

export const DEFAULT_UI_PORT = 4317;
const HOST = '127.0.0.1';
const MAX_BODY_BYTES = 1_000_000;
const DOCTOR_TIMEOUT_MS = 5000;
const HTML_URL = new URL('./ui.html', import.meta.url);
const UI_ASSETS = new Map([
  ['/ui.css', { url: new URL('./ui.css', import.meta.url), type: 'text/css; charset=utf-8' }],
  ['/ui-client.js', { url: new URL('./ui-client.js', import.meta.url), type: 'text/javascript; charset=utf-8' }],
]);

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(httpError(413, 'Request body is too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const raw = await readBody(req);
  if (!raw.trim()) throw httpError(400, 'Request body is empty.');
  try {
    return JSON.parse(raw);
  } catch {
    throw httpError(400, 'Request body is not valid JSON.');
  }
}

function summarizeDoctor(report) {
  return {
    ok: report.ok,
    failed: report.failed,
    checks: report.checks.map((check) => ({
      name: check.name,
      status: check.status,
      detail: check.detail,
      fix: check.fix || [],
    })),
  };
}

async function fetchProviderModels(body, config, fetchImpl) {
  const provider = body?.provider;
  const baseUrl = typeof body?.baseUrl === 'string' ? body.baseUrl.trim().replace(/\/+$/, '') : '';
  const apiKey = typeof body?.apiKey === 'string' && body.apiKey.trim()
    ? body.apiKey.trim()
    : provider === config.provider && baseUrl === config.baseUrl
      ? config.apiKey
      : '';
  if (!['local', 'api'].includes(provider)) throw httpError(400, 'Provider must be "local" or "api".');
  if (!baseUrl || baseUrl.length > 2000) throw httpError(400, 'A valid base URL is required.');
  try {
    const parsed = new URL(baseUrl);
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error();
  } catch {
    throw httpError(400, 'Base URL must be a valid http:// or https:// URL.');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  let response;
  let raw;
  try {
    const headers = {};
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    response = await fetchImpl(`${baseUrl}/models`, { headers, signal: controller.signal });
    raw = await response.text();
  } catch (error) {
    const reason = error?.name === 'AbortError' ? 'Connection timed out.' : error?.message || String(error);
    throw httpError(502, `Could not connect to provider: ${reason}`);
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) {
    throw httpError(502, `Provider returned HTTP ${response.status}: ${raw.slice(0, 500)}`);
  }

  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw httpError(502, 'Provider returned invalid JSON.');
  }
  if (!Array.isArray(data?.data)) throw httpError(502, 'Provider response did not include a model list.');
  const models = data.data
    .map((item) => typeof item === 'string' ? item : item && typeof item.id === 'string' ? item.id : '')
    .filter(Boolean);
  return { models };
}

export async function startUiServer({
  config,
  env = process.env,
  fetchImpl = globalThis.fetch,
  port = DEFAULT_UI_PORT,
} = {}) {
  if (!config) throw new Error('startUiServer needs a config object.');
  const listenPort = port === null || port === undefined || port === '' ? DEFAULT_UI_PORT : Number(port);
  if (!Number.isInteger(listenPort) || listenPort < 0 || listenPort > 65535) {
    throw new Error(`Invalid UI port: ${port}. Use a whole number from 0 to 65535.`);
  }

  const state = {
    history: createHistory(config),
    busy: false,
    stats: { messages: 0, toolCalls: 0, toolMs: 0, tokens: 0 },
    activity: [],
    activitySequence: 0,
  };

  const recordActivity = (event) => {
    const entry = { sequence: ++state.activitySequence, at: new Date().toISOString(), ...event };
    state.activity.push(entry);
    if (state.activity.length > 500) state.activity.shift();
  };

  const runStatus = async () => {
    const report = await runDoctor({
      env,
      cwd: config.cwd,
      provider: config.provider,
      model: config.model,
      fetchImpl,
      timeoutMs: DOCTOR_TIMEOUT_MS,
    });
    return {
      version: VERSION,
      config: {
        provider: config.provider,
        model: config.model,
        models: { ...(config.models || {}) },
        baseUrl: config.baseUrl,
        apiKeyConfigured: Boolean(config.apiKey),
        cwd: config.cwd,
        maxSteps: config.maxSteps,
        requestTimeoutMs: config.requestTimeoutMs,
        commandTimeoutSeconds: config.commandTimeoutSeconds,
        maxOutputChars: config.maxOutputChars,
        maxFileChars: config.maxFileChars,
        settingsFile: config.settingsFile,
        providerPreset: config.providerPreset || (config.provider === 'local' ? 'ollama' : 'openai'),
        customProviders: (config.customProviders || []).map(({ id, name, baseUrl, model, models, apiKey }) => ({
          id,
          name,
          baseUrl,
          model,
          models: models || [],
          apiKeyConfigured: Boolean(apiKey),
        })),
      },
      tools: toolDefinitionsFor().map((tool) => tool.function.name),
      doctor: summarizeDoctor(report),
      stats: { ...state.stats },
    };
  };

  const handleChat = async (req, res) => {
    let body;
    try {
      body = await readJson(req);
    } catch (error) {
      sendJson(res, error.status || 400, { error: error.message });
      return;
    }

    const message = typeof body?.message === 'string' ? body.message.trim() : '';
    if (!message) {
      sendJson(res, 400, { error: 'Message is empty.' });
      return;
    }
    if (state.busy) {
      sendJson(res, 409, { error: 'JARVIS is still working on the last message. Wait for it to finish.' });
      return;
    }

    state.busy = true;
    const tools = [];
    const pending = new Map();
    recordActivity({ type: 'request_start' });
    try {
      const result = await runAgentTurn(state.history, message, {
        config,
        fetchImpl,
        onModelRequest({ step, maxSteps }) {
          recordActivity({ type: 'model_request', step, maxSteps });
        },
        onToolCall(call) {
          const entry = {
            id: call.id,
            name: call.name,
            arguments: call.arguments,
            duration_ms: null,
            result: null,
          };
          pending.set(call.id, { entry, startedAt: Date.now() });
          tools.push(entry);
          recordActivity({
            type: 'tool_start',
            id: call.id,
            name: call.name,
            arguments: call.arguments,
          });
        },
        onToolResult(call, toolResult) {
          const item = pending.get(call.id);
          if (!item) return;
          item.entry.duration_ms = Date.now() - item.startedAt;
          item.entry.result = toolResult;
          pending.delete(call.id);
          state.stats.toolCalls += 1;
          state.stats.toolMs += item.entry.duration_ms;
          recordActivity({
            type: 'tool_result',
            id: call.id,
            name: call.name,
            result: toolResult,
            duration_ms: item.entry.duration_ms,
          });
        },
      });

      state.stats.messages += 1;
      const tokens = Number(result.usage?.total_tokens);
      if (Number.isFinite(tokens)) state.stats.tokens += tokens;
      recordActivity({ type: 'assistant_response', reply: result.content || '' });

      sendJson(res, 200, {
        reply: result.content,
        tools,
        steps: result.steps,
        usage: result.usage || null,
        stats: { ...state.stats },
      });
    } catch (error) {
      recordActivity({ type: 'request_error', error: error?.message || String(error) });
      sendJson(res, 502, {
        error: error?.message || String(error),
        tools,
        stats: { ...state.stats },
      });
    } finally {
      state.busy = false;
    }
  };

  const handle = async (req, res) => {
    const url = new URL(req.url || '/', `http://${HOST}`);
    const pathname = url.pathname;

    const asset = req.method === 'GET' ? UI_ASSETS.get(pathname) : null;
    if (asset) {
      const body = await fs.readFile(asset.url, 'utf8');
      res.writeHead(200, {
        'Content-Type': asset.type,
        'Cache-Control': 'no-store',
      });
      res.end(body);
      return;
    }

    if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      const html = await fs.readFile(HTML_URL, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(html);
      return;
    }

    if (req.method === 'GET' && pathname === '/api/status') {
      sendJson(res, 200, await runStatus());
      return;
    }

    if (req.method === 'GET' && pathname === '/api/activity') {
      const after = Number.parseInt(url.searchParams.get('after') || '0', 10);
      sendJson(res, 200, {
        events: state.activity.filter((event) => event.sequence > (Number.isFinite(after) ? after : 0)),
        latestSequence: state.activitySequence,
        busy: state.busy,
      });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/settings') {
      try {
        const body = await readJson(req);
        const result = await saveSettings(config, body, env);
        Object.assign(config, result.config);
        sendJson(res, 200, {
          ok: true,
          settings: {
            provider: config.provider,
            model: config.model,
            providerPreset: config.providerPreset,
            configFile: config.settingsFile,
          },
        });
      } catch (error) {
        sendJson(res, error.status || 400, { error: error?.message || String(error) });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/providers') {
      try {
        const body = await readJson(req);
        const result = await saveCustomProvider(config, body, env);
        const reloadEnv = { ...env, JARVIS_CONFIG_FILE: config.settingsFile };
        Object.assign(config, loadConfig({ env: reloadEnv, cwd: config.cwd, requireApiKey: false }));
        sendJson(res, 201, { ok: true, ...result });
      } catch (error) {
        sendJson(res, error.status || 400, { error: error?.message || String(error) });
      }
      return;
    }

    const customProviderMatch = /^\/api\/providers\/([^/]+)$/.exec(pathname);
    if (req.method === 'DELETE' && customProviderMatch) {
      try {
        await deleteCustomProvider(config, decodeURIComponent(customProviderMatch[1]), env);
        const reloadEnv = { ...env, JARVIS_CONFIG_FILE: config.settingsFile };
        Object.assign(config, loadConfig({ env: reloadEnv, cwd: config.cwd, requireApiKey: false }));
        sendJson(res, 200, { ok: true, customProviders: config.customProviders.map(({ id, name, baseUrl, model, models, apiKey }) => ({
          id,
          name,
          baseUrl,
          model,
          models: models || [],
          apiKeyConfigured: Boolean(apiKey),
        })) });
      } catch (error) {
        sendJson(res, error.status || 400, { error: error?.message || String(error) });
      }
      return;
    }

    if (req.method === 'POST' && (pathname === '/api/providers/test' || pathname === '/api/providers/models')) {
      try {
        const body = await readJson(req);
        const result = await fetchProviderModels(body, config, fetchImpl);
        sendJson(res, 200, { ok: true, ...result });
      } catch (error) {
        sendJson(res, error.status || 502, { error: error?.message || String(error) });
      }
      return;
    }

    if (req.method === 'GET' && pathname === '/api/doctor') {
      const report = await runDoctor({
        env,
        cwd: config.cwd,
        provider: config.provider,
        model: config.model,
        fetchImpl,
        timeoutMs: DOCTOR_TIMEOUT_MS,
      });
      sendJson(res, 200, summarizeDoctor(report));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/chat') {
      await handleChat(req, res);
      return;
    }

    if (pathname === '/api/agents' && (req.method === 'GET' || req.method === 'POST')) {
      try {
        if (req.method === 'GET') {
          const agents = await loadSubagents(config);
          sendJson(res, 200, { subagents: agents.map(toPublicAgent) });
        } else {
          const body = await readJson(req);
          const agent = await createSubagent(config, body);
          sendJson(res, 201, { ok: true, agent: toPublicAgent(agent) });
        }
      } catch (error) {
        sendJson(res, error.status || 400, { error: error?.message || String(error) });
      }
      return;
    }

    if (pathname.startsWith('/api/agents/') && (req.method === 'DELETE' || req.method === 'PATCH')) {
      let name;
      try {
        name = decodeURIComponent(pathname.slice('/api/agents/'.length));
        if (req.method === 'DELETE') {
          const removed = await deleteSubagent(config, name);
          sendJson(res, 200, { ok: true, deleted: removed.name });
        } else {
          const body = await readJson(req);
          const agent = await updateSubagent(config, name, body);
          sendJson(res, 200, { ok: true, agent: toPublicAgent(agent) });
        }
      } catch (error) {
        const status = error instanceof URIError ? 400 : /not found/i.test(error?.message || '') ? 404 : error?.status || 400;
        sendJson(res, status, { error: error?.message || String(error) });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/clear') {
      state.history = createHistory(config);
      state.stats = { messages: 0, toolCalls: 0, toolMs: 0, tokens: 0 };
      state.activity = [];
      state.activitySequence = 0;
      sendJson(res, 200, { ok: true, stats: { ...state.stats } });
      return;
    }

    sendJson(res, 404, { error: `Not found: ${req.method} ${pathname}` });
  };

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      if (!res.headersSent) {
        sendJson(res, 500, { error: error?.message || String(error) });
      } else {
        res.end();
      }
    });
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => {
      server.removeListener('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(listenPort, HOST);
  });

  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : listenPort;

  return {
    server,
    port: actualPort,
    url: `http://${HOST}:${actualPort}/`,
    state,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
      }),
  };
}
