import { loadConfig } from './config.js';

const DEFAULT_TIMEOUT_MS = 10000;
const PLACEHOLDER_KEYS = new Set([
  'your_api_key_here',
  'your-api-key',
  'your-api-key-here',
  'your_api_key',
  'changeme',
  'sk-...',
  'api_key_here',
]);

function pass(name, detail) {
  return { name, status: 'pass', detail, fix: [] };
}

function fail(name, detail, fix) {
  return { name, status: 'fail', detail, fix: Array.isArray(fix) ? fix : [fix] };
}

function skip(name, detail, fix) {
  return { name, status: 'skip', detail, fix: Array.isArray(fix) ? fix : fix ? [fix] : [] };
}

function checkNode(nodeVersion, fetchImpl) {
  const version = String(nodeVersion || process.version);
  const major = Number.parseInt(version.replace(/^v/, '').split('.')[0], 10);
  const hasFetch = typeof fetchImpl === 'function';

  if (Number.isFinite(major) && major >= 18 && hasFetch) {
    return pass('Node.js', `${version} is installed (18 or newer is needed).`);
  }

  const problems = [];
  if (!Number.isFinite(major) || major < 18) problems.push(`${version} is older than 18.`);
  if (!hasFetch) problems.push('Built-in fetch is not available.');
  return fail('Node.js', problems.join(' '), [
    'Install Node.js 18 or newer from https://nodejs.org.',
    'Open a new terminal, then run "jarvis --doctor" again.',
  ]);
}

function checkSettings(config) {
  const isApi = config.provider === 'api';
  const issues = [];
  const fixes = [];

  if (isApi) {
    const key = (config.apiKey || '').trim();
    const lower = key.toLowerCase();
    if (!key) {
      issues.push('JARVIS_API_KEY is not set.');
      fixes.push('Add JARVIS_API_KEY to .env or export it in your shell.');
    } else if (PLACEHOLDER_KEYS.has(lower) || lower.startsWith('your_') || /^<[^>]+>$/.test(key)) {
      issues.push('JARVIS_API_KEY still has an example or placeholder value.');
      fixes.push('Replace JARVIS_API_KEY with your real key from the API provider.');
    }
  }

  let url = null;
  try {
    url = new URL(config.baseUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error('Unsupported protocol.');
    }
  } catch {
    url = null;
    const variable = isApi ? 'JARVIS_API_BASE_URL' : 'JARVIS_LOCAL_BASE_URL';
    issues.push(`${variable} is not a valid http(s) URL: "${config.baseUrl}".`);
    fixes.push(
      isApi
        ? 'Set JARVIS_API_BASE_URL to a valid URL, for example https://api.openai.com/v1.'
        : 'Set JARVIS_LOCAL_BASE_URL to a valid URL, for example http://127.0.0.1:11434/v1.',
    );
  }

  if (!String(config.model || '').trim()) {
    issues.push('The model name is empty.');
    fixes.push(
      isApi
        ? 'Set JARVIS_API_MODEL to a model ID from your API provider.'
        : 'Set JARVIS_LOCAL_MODEL to an installed model, for example qwen2.5-coder:7b.',
    );
  }

  if (issues.length === 0) {
    const detail = isApi
      ? `Provider "api". API key is set. Base URL is ${config.baseUrl}. Model is ${config.model}.`
      : `Provider "local". No API key is needed. Base URL is ${config.baseUrl}. Model is ${config.model}.`;
    return { check: pass('API settings', detail), url };
  }

  fixes.push('Run "jarvis --doctor" again after the fix.');
  return { check: fail('API settings', issues.join(' '), fixes), url };
}

function apiErrorMessage(text) {
  try {
    const data = JSON.parse(text);
    return data?.error?.message || data?.message || text;
  } catch {
    return text;
  }
}

async function checkEndpoint({ config, fetchImpl, timeoutMs }) {
  const isApi = config.provider === 'api';
  const url = `${config.baseUrl}/models`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response;
  let raw;
  try {
    const headers = { Accept: 'application/json' };
    if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;
    response = await fetchImpl(url, { method: 'GET', headers, signal: controller.signal });
    raw = await response.text();
  } catch (error) {
    const transportFixes = isApi
      ? [
          'Check your network connection or proxy.',
          `Check JARVIS_API_BASE_URL. The current value is ${config.baseUrl}.`,
          'Run "jarvis --doctor" again.',
        ]
      : [
          'Start Ollama with "ollama serve", or start your local model server.',
          'Check JARVIS_LOCAL_BASE_URL. The default is http://127.0.0.1:11434/v1.',
          'Run "jarvis --doctor" again.',
        ];

    if (error?.name === 'AbortError') {
      return {
        check: fail('Model endpoint', `GET ${url} timed out after ${timeoutMs} ms.`, transportFixes),
      };
    }

    const reason = String(error?.cause?.message || error?.message || error);
    return {
      check: fail('Model endpoint', `Cannot reach ${url} (${reason}).`, transportFixes),
    };
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    const message = apiErrorMessage(raw || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    const suffix = message ? `: ${message}` : '';
    const fixes = [];

    if (response.status === 401 || response.status === 403) {
      if (isApi) {
        fixes.push('Check JARVIS_API_KEY. It may be wrong, expired, or not allowed to list models.');
      } else {
        fixes.push('If your local server needs a key, set JARVIS_LOCAL_API_KEY.');
        fixes.push('Ollama does not need a key. Check that JARVIS_LOCAL_BASE_URL points to your Ollama server.');
      }
    } else if (response.status === 404) {
      fixes.push(
        isApi
          ? `Check JARVIS_API_BASE_URL. It must be the OpenAI-compatible base URL for your provider. The current value is ${config.baseUrl}.`
          : 'Check JARVIS_LOCAL_BASE_URL. For Ollama, use http://127.0.0.1:11434/v1.',
      );
    } else if (response.status === 429) {
      fixes.push('The model server is rate limiting requests. Wait a moment, then run "jarvis --doctor" again.');
    } else if (response.status >= 500) {
      fixes.push('The model server returned an internal error. Check its logs, then run "jarvis --doctor" again.');
    } else {
      fixes.push(
        isApi
          ? `Check JARVIS_API_BASE_URL and the API provider status page. The current base URL is ${config.baseUrl}.`
          : 'Check your local model server logs and JARVIS_LOCAL_BASE_URL, then run "jarvis --doctor" again.',
      );
    }

    return {
      check: fail('Model endpoint', `GET ${url} returned HTTP ${response.status}${suffix}.`, fixes),
    };
  }

  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return {
      check: fail(
        'Model endpoint',
        `GET ${url} returned HTTP ${response.status}, but the body is not valid JSON.`,
        [
          isApi
            ? 'Check that JARVIS_API_BASE_URL points to an OpenAI-compatible API endpoint that supports GET /models.'
            : 'Check that JARVIS_LOCAL_BASE_URL points to an OpenAI-compatible server that supports GET /models. For Ollama, use http://127.0.0.1:11434/v1.',
          'Run "jarvis --doctor" again after the fix.',
        ],
      ),
    };
  }

  if (!data || !Array.isArray(data.data)) {
    return {
      check: fail(
        'Model endpoint',
        `GET ${url} returned HTTP ${response.status}, but the JSON is not an OpenAI-style model list.`,
        [
          isApi
            ? 'Check that JARVIS_API_BASE_URL points to an OpenAI-compatible API endpoint that supports GET /models.'
            : 'Check that JARVIS_LOCAL_BASE_URL points to an OpenAI-compatible server that supports GET /models.',
          'Run "jarvis --doctor" again after the fix.',
        ],
      ),
    };
  }

  const ids = data.data
    .map((item) => (typeof item === 'string' ? item : item?.id))
    .filter((id) => typeof id === 'string' && id.trim() !== '');
  const modelIds = [...new Set(ids)];

  return {
    check: pass(
      'Model endpoint',
      `GET ${url} is reachable and returned ${modelIds.length} model${modelIds.length === 1 ? '' : 's'}.`,
    ),
    modelIds,
  };
}

function checkModel(config, endpointResult) {
  const name = 'Configured model';
  if (endpointResult.check.status !== 'pass') {
    return skip(name, 'Skipped because the model endpoint check did not pass.', [
      'Fix the model endpoint failure first, then run "jarvis --doctor" again.',
    ]);
  }
  if (!String(config.model || '').trim()) {
    return skip(name, 'Skipped because the model name is empty.', [
      'Fix the API settings failure first, then run "jarvis --doctor" again.',
    ]);
  }

  const ids = endpointResult.modelIds || [];
  if (ids.includes(config.model)) {
    return pass(name, `Model "${config.model}" is available.`);
  }

  const shownIds = ids.slice(0, 8).map((id) => `"${id}"`).join(', ');
  const more = ids.length > 8 ? `, and ${ids.length - 8} more` : '';
  const available = ids.length > 0 ? `${shownIds}${more}` : 'none';
  const fixes = [];

  if (config.provider === 'local') {
    fixes.push(
      `Run "ollama pull ${config.model}" to download the model, or set JARVIS_LOCAL_MODEL to one of the available models.`,
    );
    if (ids.length === 0) {
      fixes.push('If you use a different local server, load a model into that server.');
    }
  } else {
    fixes.push(
      `Set JARVIS_API_MODEL to an available model ID, or check that your API key can access "${config.model}".`,
    );
    if (ids.length === 0) {
      fixes.push('Check that the API endpoint supports GET /models and that your key can access a model.');
    }
  }

  fixes.push('Run "jarvis --doctor" again after the fix.');
  return fail(
    name,
    `Model "${config.model}" is not in the endpoint model list. Available models: ${available}.`,
    fixes,
  );
}

function finish(checks) {
  const failed = checks.filter((check) => check.status === 'fail').length;
  return { ok: failed === 0, failed, checks };
}

export async function runDoctor({
  env = process.env,
  cwd = process.cwd(),
  provider,
  model,
  fetchImpl = globalThis.fetch,
  nodeVersion = process.version,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const checks = [];
  checks.push(checkNode(nodeVersion, fetchImpl));

  let config;
  try {
    config = loadConfig({ env, cwd, provider, model, requireApiKey: false });
  } catch (error) {
    checks.push(
      fail('API settings', error.message, [
        'Set JARVIS_PROVIDER to "local" or "api", or pass --provider local or --provider api.',
        'Run "jarvis --doctor" again after the fix.',
      ]),
    );
    checks.push(
      skip('Model endpoint', 'Skipped because the provider setting is invalid.', [
        'Fix the API settings failure first, then run "jarvis --doctor" again.',
      ]),
    );
    checks.push(
      skip('Configured model', 'Skipped because the provider setting is invalid.', [
        'Fix the API settings failure first, then run "jarvis --doctor" again.',
      ]),
    );
    return finish(checks);
  }

  const settings = checkSettings(config);
  checks.push(settings.check);

  let endpointResult;
  if (!settings.url) {
    endpointResult = {
      check: skip('Model endpoint', 'Skipped because the base URL setting is invalid.', [
        'Fix the API settings failure first, then run "jarvis --doctor" again.',
      ]),
    };
  } else if (typeof fetchImpl !== 'function') {
    endpointResult = {
      check: skip('Model endpoint', 'Skipped because built-in fetch is not available.', [
        'Install Node.js 18 or newer, then run "jarvis --doctor" again.',
      ]),
    };
  } else {
    endpointResult = await checkEndpoint({ config, fetchImpl, timeoutMs });
  }

  checks.push(endpointResult.check);
  checks.push(checkModel(config, endpointResult));

  return finish(checks);
}

export function formatDoctorReport(report) {
  const lines = ['JARVIS doctor', ''];

  for (const check of report.checks) {
    lines.push(`[${check.status.toUpperCase()}] ${check.name}: ${check.detail}`);
    for (const fix of check.fix || []) {
      lines.push(`       Fix: ${fix}`);
    }
  }

  lines.push('');
  if (report.ok) {
    lines.push('All checks passed. You can run "jarvis".');
  } else {
    lines.push(
      `${report.failed} check${report.failed === 1 ? '' : 's'} failed. Fix the items marked FAIL, then run "jarvis --doctor" again.`,
    );
  }

  return lines.join('\n');
}
