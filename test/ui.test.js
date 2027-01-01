import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { HELP_TEXT, main, parseArgs } from '../src/cli.js';
import { DEFAULT_UI_PORT, startUiServer } from '../src/ui.js';

function jsonReply(data) {
  return { ok: true, status: 200, text: async () => JSON.stringify(data) };
}

function listReply(ids) {
  return jsonReply({
    object: 'list',
    data: ids.map((id) => ({ id, object: 'model' })),
  });
}

function makeModelFetch({ models = ['qwen2.5-coder:7b'], replies = [] } = {}) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const method = (options.method || 'GET').toUpperCase();
    calls.push({ url, method, options, body: options.body ? JSON.parse(options.body) : null });
    if (method === 'GET' && url.endsWith('/models')) return listReply(models);
    const next = replies.shift();
    if (!next) throw new Error('The fake model has no more replies.');
    if (next instanceof Error) throw next;
    return jsonReply(next);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

async function withUi(fn, { env = {}, setup } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-ui-test-'));
  const testEnv = {
    JARVIS_SUBAGENTS_FILE: path.join(dir, 'subagents.json'),
    JARVIS_CONFIG_FILE: path.join(dir, 'config.json'),
    ...env,
  };
  const config = loadConfig({ env: testEnv, cwd: dir });
  const fake = setup ? setup(config, dir) : makeModelFetch();
  const ui = await startUiServer({ config, env: testEnv, fetchImpl: fake, port: 0 });
  try {
    return await fn({ ui, fake, dir, config });
  } finally {
    await ui.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function getJson(url, options) {
  const res = await fetch(url, options);
  return { res, data: await res.json() };
}

function capture() {
  let text = '';
  const stream = {
    write(chunk) {
      text += chunk;
      return true;
    },
  };
  return {
    stream,
    get text() {
      return text;
    },
  };
}

test('web UI serves the page on localhost with the chat, composer, and status panels', async () => {
  await withUi(async ({ ui }) => {
    assert.match(ui.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    assert.equal(DEFAULT_UI_PORT, 4317);

    const res = await fetch(ui.url);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/html/);
    const html = await res.text();
    assert.match(html, /<title>JARVIS Linux<\/title>/);
    assert.match(html, /id="stream"/);
    assert.match(html, /id="input"/);
    assert.match(html, /id="doctor"/);
    assert.match(html, /id="agentsList"/);
    assert.match(html, /id="agentForm"/);
    assert.match(html, /id="agentCancel"/);
    assert.match(html, /value="edit_file"/);
    assert.match(html, /id="sideNav"/);
    for (const view of ['dashboard', 'agents', 'workspace', 'marketplace', 'settings']) {
      assert.match(html, new RegExp(`data-view="${view}"`));
      assert.match(html, new RegExp(`id="view-${view}"`));
    }
    assert.match(html, /id="settingsForm"/);
    assert.match(html, /id="settingProvider"/);
    assert.match(html, /id="settingModel"/);
    assert.match(html, /id="settingPreset"/);
    for (const preset of ['groq', 'oneai', 'aion', 'gonka', 'openrouter', 'gemini', 'openai', 'opencode', 'lmstudio', 'ai_gateway', 'cohere', 'venice']) {
      assert.match(html, new RegExp(`value="${preset}"`));
    }
    assert.match(html, /id="settingBaseUrl"/);
    assert.match(html, /id="settingApiKey"/);
    assert.match(html, /id="removeApiKey"/);
    assert.match(html, /id="settingCwd"/);
    assert.match(html, /id="testProvider"/);
    assert.match(html, /id="fetchModels"/);
    assert.match(html, /id="availableModels"/);
    assert.match(html, /id="providerForm"/);
    assert.match(html, /id="providerName"/);
    assert.match(html, /id="providerConnect"/);
    assert.match(html, /id="providerModels"/);
    assert.match(html, /id="customProvidersList"/);
    assert.match(html, /id="settingMaxSteps"/);
    assert.match(html, /id="settingRequestTimeout"/);
    assert.match(html, /id="settingCommandTimeout"/);
    assert.match(html, /id="settingMaxOutput"/);
    assert.match(html, /id="settingMaxFile"/);
    assert.match(html, /id="settingSave"/);
    assert.match(html, /value="local"/);
    assert.match(html, /value="api"/);
    assert.match(html, /href="\/ui\.css"/);
    assert.match(html, /src="\/ui-client\.js"/);

    const cssRes = await fetch(new URL('/ui.css', ui.url));
    assert.equal(cssRes.status, 200);
    assert.match(cssRes.headers.get('content-type'), /text\/css/);
    const css = await cssRes.text();
    assert.match(css, /\.settings-form/);
    assert.match(css, /\.log-meta/);
    assert.match(css, /\.tool-sections/);

    const clientRes = await fetch(new URL('/ui-client.js', ui.url));
    assert.equal(clientRes.status, 200);
    assert.match(clientRes.headers.get('content-type'), /javascript/);
    const client = await clientRes.text();
    assert.match(client, /agent-edit/);
    assert.match(client, /\/api\/agents/);
    assert.match(client, /\/api\/chat/);
    assert.match(client, /\/api\/activity/);
    assert.match(client, /\/api\/status/);
    assert.match(client, /\/api\/settings/);
    assert.match(client, /submitSettings/);
    assert.match(client, /logMeta/);
    assert.match(client, /INPUT ARGUMENTS/);
    assert.match(client, /EXECUTION OUTPUT/);
  });
});

test('GET /api/status returns config, tools, doctor checks, and zero session stats', async () => {
  await withUi(async ({ ui, fake }) => {
    const { res, data } = await getJson(new URL('/api/status', ui.url));
    assert.equal(res.status, 200);
    assert.equal(data.version, '0.8.1');
    assert.equal(data.config.provider, 'local');
    assert.equal(data.config.model, 'qwen2.5-coder:7b');
    assert.equal(data.config.baseUrl, 'http://127.0.0.1:11434/v1');
    assert.deepEqual(data.config.models, { local: 'qwen2.5-coder:7b', api: 'gpt-4o-mini' });
    assert.match(data.config.settingsFile, /config\.json$/);
    assert.deepEqual(data.tools, [
      'shell',
      'read_file',
      'write_file',
      'edit_file',
      'list_dir',
      'create_subagent',
      'update_subagent',
      'list_subagents',
      'delete_subagent',
      'run_subagent',
    ]);
    assert.equal(data.doctor.ok, true);
    assert.deepEqual(
      data.doctor.checks.map((check) => check.status),
      ['pass', 'pass', 'pass', 'pass'],
    );
    assert.deepEqual(data.stats, { messages: 0, toolCalls: 0, toolMs: 0, tokens: 0 });
    assert.ok(fake.calls.some((call) => call.method === 'GET' && call.url.endsWith('/models')));
  });
});

test('POST /api/settings saves provider and model, uses them for chat, and keeps them for the next start', async () => {
  const replies = [{ choices: [{ message: { role: 'assistant', content: 'API answer.' } }], usage: { total_tokens: 7 } }];
  await withUi(
    async ({ ui, fake, dir }) => {
      const postSettings = (body) =>
        getJson(new URL('/api/settings', ui.url), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });

      const before = await getJson(new URL('/api/status', ui.url));
      assert.equal(before.data.config.provider, 'local');
      assert.equal(before.data.config.model, 'qwen2.5-coder:7b');

      const saved = await postSettings({ provider: 'api', model: 'gpt-4o-test' });
      assert.equal(saved.res.status, 200);
      assert.equal(saved.data.ok, true);
      assert.equal(saved.data.settings.provider, 'api');
      assert.equal(saved.data.settings.model, 'gpt-4o-test');
      assert.equal(saved.data.settings.configFile, path.join(dir, 'config.json'));

      const file = JSON.parse(await fs.readFile(path.join(dir, 'config.json'), 'utf8'));
      assert.equal(file.version, 1);
      assert.equal(file.provider, 'api');
      assert.deepEqual(file.models, { local: 'qwen2.5-coder:7b', api: 'gpt-4o-test' });

      const status = await getJson(new URL('/api/status', ui.url));
      assert.equal(status.data.config.provider, 'api');
      assert.equal(status.data.config.model, 'gpt-4o-test');
      assert.equal(status.data.config.baseUrl, 'https://api.openai.com/v1');
      assert.deepEqual(status.data.config.models, { local: 'qwen2.5-coder:7b', api: 'gpt-4o-test' });
      assert.equal(status.data.doctor.ok, true);

      const chat = await getJson(new URL('/api/chat', ui.url), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'hello api' }),
      });
      assert.equal(chat.res.status, 200);
      assert.equal(chat.data.reply, 'API answer.');
      const call = fake.calls.filter((item) => item.method === 'POST').at(-1);
      assert.equal(call.url, 'https://api.openai.com/v1/chat/completions');
      assert.equal(call.body.model, 'gpt-4o-test');
      assert.equal(call.options.headers.Authorization, 'Bearer test-key');

      const switched = await postSettings({ provider: 'local', model: 'llama3.2:3b' });
      assert.equal(switched.res.status, 200);
      assert.equal(switched.data.settings.provider, 'local');
      assert.equal(switched.data.settings.model, 'llama3.2:3b');
      const savedAgain = JSON.parse(await fs.readFile(path.join(dir, 'config.json'), 'utf8'));
      assert.equal(savedAgain.provider, 'local');
      assert.deepEqual(savedAgain.models, { local: 'llama3.2:3b', api: 'gpt-4o-test' });
      const localStatus = await getJson(new URL('/api/status', ui.url));
      assert.equal(localStatus.data.config.provider, 'local');
      assert.equal(localStatus.data.config.model, 'llama3.2:3b');
      assert.equal(localStatus.data.config.baseUrl, 'http://127.0.0.1:11434/v1');

      const env = { JARVIS_CONFIG_FILE: path.join(dir, 'config.json'), JARVIS_API_KEY: 'test-key' };
      const reloaded = loadConfig({ env, cwd: dir });
      assert.equal(reloaded.provider, 'local');
      assert.equal(reloaded.model, 'llama3.2:3b');
      assert.equal(reloaded.models.api, 'gpt-4o-test');

      const fromEnv = loadConfig({ env: { ...env, JARVIS_PROVIDER: 'api', JARVIS_API_MODEL: 'env-model' }, cwd: dir });
      assert.equal(fromEnv.provider, 'api');
      assert.equal(fromEnv.model, 'env-model');
      assert.equal(fromEnv.baseUrl, 'https://api.openai.com/v1');
    },
    {
      env: { JARVIS_API_KEY: 'test-key' },
      setup: () => makeModelFetch({ models: ['qwen2.5-coder:7b', 'gpt-4o-test'], replies }),
    },
  );
});

test('POST /api/settings saves provider endpoints and runtime limits', async () => {
  await withUi(async ({ ui, dir }) => {
    await fs.mkdir(path.join(dir, 'workspace'));
    const saved = await getJson(new URL('/api/settings', ui.url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'local',
        model: 'llama3.2:3b',
        baseUrl: 'http://127.0.0.1:8080/v1',
        cwd: path.join(dir, 'workspace'),
        maxSteps: 25,
        requestTimeoutMs: 60000,
        commandTimeoutSeconds: 30,
        maxOutputChars: 40000,
        maxFileChars: 300000,
      }),
    });
    assert.equal(saved.res.status, 200);
    const file = JSON.parse(await fs.readFile(path.join(dir, 'config.json'), 'utf8'));
    assert.equal(file.baseUrls.local, 'http://127.0.0.1:8080/v1');
    assert.equal(file.cwd, path.join(dir, 'workspace'));
    assert.deepEqual(file.limits, {
      maxSteps: 25,
      requestTimeoutMs: 60000,
      commandTimeoutSeconds: 30,
      maxOutputChars: 40000,
      maxFileChars: 300000,
    });
    const status = await getJson(new URL('/api/status', ui.url));
    assert.equal(status.data.config.baseUrl, 'http://127.0.0.1:8080/v1');
    assert.equal(status.data.config.cwd, path.join(dir, 'workspace'));
    assert.equal(status.data.config.maxSteps, 25);
    assert.equal(status.data.config.requestTimeoutMs, 60000);
    const restarted = loadConfig({
      env: { JARVIS_CONFIG_FILE: path.join(dir, 'config.json') },
      cwd: dir,
    });
    assert.equal(restarted.cwd, path.join(dir, 'workspace'));
  });
});

test('saved provider keys can be removed and config files are owner-only', async () => {
  await withUi(async ({ ui, dir }) => {
    const post = (body) => getJson(new URL('/api/settings', ui.url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const saved = await post({ provider: 'local', model: 'qwen2.5-coder:7b', apiKey: 'local-secret' });
    assert.equal(saved.res.status, 200);
    const configPath = path.join(dir, 'config.json');
    assert.equal((await fs.stat(configPath)).mode & 0o777, 0o600);
    const cleared = await post({
      provider: 'local',
      model: 'qwen2.5-coder:7b',
      removeApiKey: true,
    });
    assert.equal(cleared.res.status, 200);
    const file = JSON.parse(await fs.readFile(configPath, 'utf8'));
    assert.deepEqual(file.apiKeys, {});
  });
});

test('provider connection and model discovery use the entered endpoint and key', async () => {
  await withUi(async ({ ui, fake }) => {
    const request = (path) => getJson(new URL(path, ui.url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'api',
        baseUrl: 'https://models.example.test/v1/',
        apiKey: 'temporary-key',
      }),
    });

    const tested = await request('/api/providers/test');
    assert.equal(tested.res.status, 200);
    assert.deepEqual(tested.data.models, ['qwen2.5-coder:7b']);
    const listed = await request('/api/providers/models');
    assert.equal(listed.res.status, 200);
    assert.deepEqual(listed.data.models, ['qwen2.5-coder:7b']);
    const modelCalls = fake.calls.filter((call) => call.url === 'https://models.example.test/v1/models');
    assert.equal(modelCalls.length, 2);
    assert.equal(modelCalls[0].options.headers.Authorization, 'Bearer temporary-key');

    const invalid = await getJson(new URL('/api/providers/test', ui.url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'api', baseUrl: 'file:///etc/passwd' }),
    });
    assert.equal(invalid.res.status, 400);
    assert.match(invalid.data.error, /http:\/\/ or https:\/\//);
  });
});

test('custom providers can be added, selected, persisted, and deleted without exposing keys', async () => {
  await withUi(async ({ ui, dir }) => {
    const request = (url, body, method = 'POST') => getJson(new URL(url, ui.url), {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

    const added = await request('/api/providers', {
      name: 'Private-compatible',
      baseUrl: 'https://provider.example.test/v1',
      model: 'model-a',
      apiKey: 'test-key',
      models: ['model-a', 'model-b'],
    });
    assert.equal(added.res.status, 201);
    assert.equal(added.data.provider.name, 'Private-compatible');
    assert.equal(added.data.provider.apiKeyConfigured, true);
    assert.equal(JSON.stringify(added.data).includes('test-key'), false);

    const status = await request('/api/status', undefined, 'GET');
    assert.equal(status.data.config.customProviders.length, 1);
    assert.equal(status.data.config.customProviders[0].apiKeyConfigured, true);
    assert.equal(JSON.stringify(status.data).includes('test-key'), false);

    const active = await request('/api/settings', {
      provider: 'api',
      providerPreset: 'custom:' + added.data.provider.id,
      model: 'model-b',
      baseUrl: 'https://provider.example.test/v1',
      apiKey: '',
    });
    assert.equal(active.res.status, 200);
    const file = JSON.parse(await fs.readFile(path.join(dir, 'config.json'), 'utf8'));
    assert.equal(file.providerPreset, 'custom:' + added.data.provider.id);
    assert.equal(file.customProviders[0].model, 'model-b');
    assert.equal(file.customProviders[0].apiKey, 'test-key');
    const restarted = loadConfig({
      env: { JARVIS_CONFIG_FILE: path.join(dir, 'config.json') },
      cwd: dir,
    });
    assert.equal(restarted.provider, 'api');
    assert.equal(restarted.model, 'model-b');
    assert.equal(restarted.baseUrl, 'https://provider.example.test/v1');
    assert.equal(restarted.apiKey, 'test-key');

    const removed = await request('/api/providers/' + encodeURIComponent(added.data.provider.id), undefined, 'DELETE');
    assert.equal(removed.res.status, 200);
    const afterDelete = await request('/api/status', undefined, 'GET');
    assert.equal(afterDelete.data.config.customProviders.length, 0);
    assert.equal(afterDelete.data.config.providerPreset, 'openai');
    assert.equal(afterDelete.data.config.apiKeyConfigured, false);
  });
});

test('POST /api/settings rejects bad input and leaves the saved file unchanged', async () => {
  await withUi(async ({ ui, dir }) => {
    const postSettings = (body) =>
      getJson(new URL('/api/settings', ui.url), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

    const missingProvider = await postSettings({ model: 'x' });
    assert.equal(missingProvider.res.status, 400);
    assert.match(missingProvider.data.error, /Provider must be "local" or "api"/);

    const unknownProvider = await postSettings({ provider: 'cloud', model: 'x' });
    assert.equal(unknownProvider.res.status, 400);
    assert.match(unknownProvider.data.error, /Provider must be "local" or "api"/);

    const emptyModel = await postSettings({ provider: 'local', model: '   ' });
    assert.equal(emptyModel.res.status, 400);
    assert.match(emptyModel.data.error, /Model is required/);

    const longModel = await postSettings({ provider: 'local', model: 'x'.repeat(201) });
    assert.equal(longModel.res.status, 400);
    assert.match(longModel.data.error, /too long/);

    const noKey = await postSettings({ provider: 'api', model: 'gpt-4o-mini' });
    assert.equal(noKey.res.status, 400);
    assert.match(noKey.data.error, /JARVIS_API_KEY is not set/);

    const badJson = await getJson(new URL('/api/settings', ui.url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{oops',
    });
    assert.equal(badJson.res.status, 400);
    assert.match(badJson.data.error, /not valid JSON/);

    await assert.rejects(fs.access(path.join(dir, 'config.json')));

    const saved = await postSettings({ provider: 'local', model: 'llama3.2:3b' });
    assert.equal(saved.res.status, 200);
    assert.equal(saved.data.settings.model, 'llama3.2:3b');

    const badAfter = await postSettings({ provider: 'api', model: 'gpt-4o-mini' });
    assert.equal(badAfter.res.status, 400);
    const file = JSON.parse(await fs.readFile(path.join(dir, 'config.json'), 'utf8'));
    assert.equal(file.provider, 'local');
    assert.equal(file.models.local, 'llama3.2:3b');

    const status = await getJson(new URL('/api/status', ui.url));
    assert.equal(status.data.config.provider, 'local');
    assert.equal(status.data.config.model, 'llama3.2:3b');
  });

  await withUi(
    async ({ ui, dir }) => {
      const res = await getJson(new URL('/api/settings', ui.url), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'api', model: 'gpt-4o-mini' }),
      });
      assert.equal(res.res.status, 400);
      assert.match(res.data.error, /JARVIS_API_KEY is not set/);
      await assert.rejects(fs.access(path.join(dir, 'config.json')));
    },
    { env: { JARVIS_PROVIDER: 'local' } },
  );
});

test('GET /api/activity exposes tool start and result events while a chat request is still running', async () => {
  const replies = [
    {
      choices: [{
        message: {
          role: 'assistant',
          tool_calls: [{
            id: 'call_live_1',
            type: 'function',
            function: {
              name: 'shell',
              arguments: JSON.stringify({ command: `node -e "setTimeout(() => console.log('live-tool-done'), 1200)"` }),
            },
          }],
        },
      }],
    },
    { choices: [{ message: { role: 'assistant', content: 'Finished checking.' } }] },
  ];

  await withUi(async ({ ui }) => {
    let responseFinished = false;
    const chatRequest = fetch(new URL('/api/chat', ui.url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'check it live' }),
    }).then(async (res) => {
      responseFinished = true;
      return { res, data: await res.json() };
    });

    let cursor = 0;
    const events = [];
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && !events.some((event) => event.type === 'tool_start')) {
      const { res, data } = await getJson(new URL('/api/activity?after=' + cursor, ui.url));
      assert.equal(res.status, 200);
      events.push(...data.events);
      if (data.events.length) cursor = data.events.at(-1).sequence;
      if (!events.some((event) => event.type === 'tool_start')) {
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
    }

    assert.ok(events.some((event) => event.type === 'request_start'));
    assert.ok(events.some((event) => event.type === 'model_request'));
    assert.ok(events.some((event) => event.type === 'tool_start' && event.name === 'shell'), JSON.stringify(events));
    assert.equal(responseFinished, false);

    while (Date.now() < deadline && !events.some((event) => event.type === 'tool_result')) {
      const { data } = await getJson(new URL('/api/activity?after=' + cursor, ui.url));
      events.push(...data.events);
      if (data.events.length) cursor = data.events.at(-1).sequence;
      if (!events.some((event) => event.type === 'tool_result')) {
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
    }
    assert.ok(events.some((event) => event.type === 'tool_result' && event.result.stdout.includes('live-tool-done')));
    const response = await chatRequest;
    assert.equal(response.res.status, 200);
    assert.equal(response.data.reply, 'Finished checking.');
    assert.ok(events.every((event, index) => index === 0 || event.sequence > events[index - 1].sequence));
  }, {
    setup: () => makeModelFetch({ replies }),
  });
});

test('POST /api/chat runs the agent, shows tool calls, keeps history, and clears the session', async () => {
  const replies = [
    {
      choices: [
        {
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: 'call_ui_1',
                type: 'function',
                function: {
                  name: 'shell',
                  arguments: JSON.stringify({ command: `node -e "console.log('ui-shell-ok')"` }),
                },
              },
            ],
          },
        },
      ],
      usage: { total_tokens: 120 },
    },
    {
      choices: [{ message: { role: 'assistant', content: 'I ran the command.' } }],
      usage: { total_tokens: 45 },
    },
    {
      choices: [{ message: { role: 'assistant', content: 'Second answer.' } }],
      usage: { total_tokens: 30 },
    },
  ];

  await withUi(
    async ({ ui, fake, dir }) => {
      const send = (message) =>
        getJson(new URL('/api/chat', ui.url), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message }),
        });

      const first = await send('run the test command');
      assert.equal(first.res.status, 200);
      assert.equal(first.data.reply, 'I ran the command.');
      assert.equal(first.data.steps, 2);
      assert.equal(first.data.tools.length, 1);
      assert.equal(first.data.tools[0].name, 'shell');
      assert.equal(first.data.tools[0].arguments.command, `node -e "console.log('ui-shell-ok')"`);
      assert.match(first.data.tools[0].result.stdout, /ui-shell-ok/);
      assert.equal(first.data.tools[0].result.exit_code, 0);
      assert.equal(typeof first.data.tools[0].duration_ms, 'number');
      assert.deepEqual(first.data.stats, { messages: 1, toolCalls: 1, toolMs: first.data.stats.toolMs, tokens: 45 });
      assert.ok(first.data.stats.toolMs >= 0);

      const chatCalls = fake.calls.filter((call) => call.method === 'POST');
      assert.equal(chatCalls.length, 2);
      assert.equal(chatCalls[0].url, 'http://127.0.0.1:11434/v1/chat/completions');
      assert.equal(chatCalls[0].body.messages[0].role, 'system');
      assert.match(chatCalls[0].body.messages[0].content, /FULL ACCESS/);
      assert.equal(chatCalls[0].body.messages[1].content, 'run the test command');
      assert.equal(chatCalls[1].body.messages.at(-1).role, 'tool');
      assert.match(chatCalls[1].body.messages.at(-1).content, /ui-shell-ok/);

      const second = await send('and again');
      assert.equal(second.res.status, 200);
      assert.equal(second.data.reply, 'Second answer.');
      const thirdCall = fake.calls.filter((call) => call.method === 'POST')[2];
      assert.ok(thirdCall.body.messages.some((message) => message.role === 'user' && message.content === 'run the test command'));
      assert.equal(second.data.stats.messages, 2);
      assert.equal(second.data.stats.toolCalls, 1);
      assert.equal(second.data.stats.tokens, 75);

      const cleared = await getJson(new URL('/api/clear', ui.url), { method: 'POST' });
      assert.equal(cleared.res.status, 200);
      assert.deepEqual(cleared.data.stats, { messages: 0, toolCalls: 0, toolMs: 0, tokens: 0 });
      assert.equal(ui.state.history.length, 1);
      assert.equal(ui.state.history[0].role, 'system');
      const activity = await getJson(new URL('/api/activity', ui.url));
      assert.deepEqual(activity.data.events, []);
      assert.equal(activity.data.latestSequence, 0);

      const status = await getJson(new URL('/api/status', ui.url));
      assert.deepEqual(status.data.stats, { messages: 0, toolCalls: 0, toolMs: 0, tokens: 0 });
      assert.ok(dir);
    },
    { setup: () => makeModelFetch({ replies }) },
  );
});

test('POST /api/chat validates the request and reports model errors', async () => {
  await withUi(
    async ({ ui }) => {
      const post = (body, contentType = 'application/json') =>
        getJson(new URL('/api/chat', ui.url), {
          method: 'POST',
          headers: { 'Content-Type': contentType },
          body,
        });

      const empty = await post(JSON.stringify({ message: '   ' }));
      assert.equal(empty.res.status, 400);
      assert.match(empty.data.error, /Message is empty/);

      const badJson = await post('{not json');
      assert.equal(badJson.res.status, 400);
      assert.match(badJson.data.error, /not valid JSON/);

      const noBody = await getJson(new URL('/api/chat', ui.url), { method: 'POST' });
      assert.equal(noBody.res.status, 400);

      const failed = await post(JSON.stringify({ message: 'hello' }));
      assert.equal(failed.res.status, 502);
      assert.match(failed.data.error, /local model/);
      assert.match(failed.data.error, /ECONNREFUSED/);
      assert.deepEqual(failed.data.tools, []);

      const missing = await getJson(new URL('/api/nope', ui.url));
      assert.equal(missing.res.status, 404);
      assert.match(missing.data.error, /Not found/);
    },
    {
      setup: () =>
        makeModelFetch({
          replies: [Object.assign(new TypeError('fetch failed'), { cause: new Error('connect ECONNREFUSED 127.0.0.1:11434') })],
        }),
    },
  );
});

test('GET /api/doctor reports a failed setup check in the web UI', async () => {
  await withUi(
    async ({ ui }) => {
      const { res, data } = await getJson(new URL('/api/doctor', ui.url));
      assert.equal(res.status, 200);
      assert.equal(data.ok, false);
      const model = data.checks.find((check) => check.name === 'Configured model');
      assert.equal(model.status, 'fail');
      assert.ok(model.fix.some((line) => line.includes('ollama pull qwen2.5-coder:7b')));

      const status = await getJson(new URL('/api/status', ui.url));
      assert.equal(status.data.doctor.ok, false);
    },
    { setup: () => makeModelFetch({ models: ['llama3.2:latest'] }) },
  );
});

test('web UI agent API creates, lists, updates, and deletes saved sub-agents', async () => {
  await withUi(async ({ ui, dir }) => {
    const list = await getJson(new URL('/api/agents', ui.url));
    assert.equal(list.res.status, 200);
    assert.deepEqual(list.data.subagents, []);

    const post = (body) =>
      getJson(new URL('/api/agents', ui.url), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

    const invalid = await post({ name: 'Empty' });
    assert.equal(invalid.res.status, 400);
    assert.match(invalid.data.error, /description is required/);

    const created = await post({
      name: 'Code Reviewer',
      description: 'Reviews code for bugs',
      instructions: 'Read the files and report bugs with line numbers.',
      tools: ['read_file', 'list_dir'],
    });
    assert.equal(created.res.status, 201);
    assert.equal(created.data.agent.name, 'code-reviewer');
    assert.deepEqual(created.data.agent.tools, ['read_file', 'list_dir']);
    assert.equal(created.data.agent.model, null);

    const saved = JSON.parse(await fs.readFile(path.join(dir, 'subagents.json'), 'utf8'));
    assert.equal(saved.subagents.length, 1);
    assert.equal(saved.subagents[0].name, 'code-reviewer');

    const duplicate = await post({ name: 'code-reviewer', description: 'Again', instructions: 'Again.' });
    assert.equal(duplicate.res.status, 400);
    assert.match(duplicate.data.error, /already exists/);

    const after = await getJson(new URL('/api/agents', ui.url));
    assert.equal(after.data.subagents.length, 1);
    assert.equal(after.data.subagents[0].description, 'Reviews code for bugs');

    const patched = await getJson(new URL('/api/agents/code-reviewer', ui.url), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        description: 'Reviews code and tests',
        instructions: 'Read the files and report bugs and missing tests.',
        tools: ['read_file'],
        model: 'gpt-4o-mini',
      }),
    });
    assert.equal(patched.res.status, 200);
    assert.equal(patched.data.agent.name, 'code-reviewer');
    assert.equal(patched.data.agent.description, 'Reviews code and tests');
    assert.equal(patched.data.agent.instructions, 'Read the files and report bugs and missing tests.');
    assert.deepEqual(patched.data.agent.tools, ['read_file']);
    assert.equal(patched.data.agent.model, 'gpt-4o-mini');

    const invalidPatch = await getJson(new URL('/api/agents/code-reviewer', ui.url), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tools: [] }),
    });
    assert.equal(invalidPatch.res.status, 400);
    assert.match(invalidPatch.data.error, /at least one tool/);

    const missingPatch = await getJson(new URL('/api/agents/nope', ui.url), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ description: 'x' }),
    });
    assert.equal(missingPatch.res.status, 404);
    assert.match(missingPatch.data.error, /not found/);

    const afterPatch = await getJson(new URL('/api/agents', ui.url));
    assert.equal(afterPatch.data.subagents[0].description, 'Reviews code and tests');
    assert.equal(afterPatch.data.subagents[0].model, 'gpt-4o-mini');

    const removed = await getJson(new URL('/api/agents/code-reviewer', ui.url), { method: 'DELETE' });
    assert.equal(removed.res.status, 200);
    assert.equal(removed.data.deleted, 'code-reviewer');
    assert.deepEqual((await getJson(new URL('/api/agents', ui.url))).data.subagents, []);

    const missing = await getJson(new URL('/api/agents/code-reviewer', ui.url), { method: 'DELETE' });
    assert.equal(missing.res.status, 404);
    assert.match(missing.data.error, /not found/);
  });
});

test('POST /api/chat can create a sub-agent that the web UI lists', async () => {
  const replies = [
    {
      choices: [
        {
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: 'call_agent_1',
                type: 'function',
                function: {
                  name: 'create_subagent',
                  arguments: JSON.stringify({
                    name: 'Researcher',
                    description: 'Finds facts in files',
                    instructions: 'Search files and report facts with sources.',
                    tools: ['read_file', 'list_dir'],
                  }),
                },
              },
            ],
          },
        },
      ],
    },
    { choices: [{ message: { role: 'assistant', content: 'I created the researcher sub-agent.' } }] },
  ];

  await withUi(
    async ({ ui }) => {
      const chat = await getJson(new URL('/api/chat', ui.url), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Create a researcher sub-agent.' }),
      });
      assert.equal(chat.res.status, 200);
      assert.equal(chat.data.reply, 'I created the researcher sub-agent.');
      assert.equal(chat.data.tools.length, 1);
      assert.equal(chat.data.tools[0].name, 'create_subagent');
      assert.equal(chat.data.tools[0].result.ok, true);
      assert.equal(chat.data.tools[0].result.agent.name, 'researcher');

      const list = await getJson(new URL('/api/agents', ui.url));
      assert.equal(list.data.subagents.length, 1);
      assert.equal(list.data.subagents[0].name, 'researcher');
      assert.deepEqual(list.data.subagents[0].tools, ['read_file', 'list_dir']);
    },
    { setup: () => makeModelFetch({ replies }) },
  );
});

test('--ui and --port parse, validate, and show in the help text', async () => {
  const options = parseArgs(['--ui', '--port', '8080', '--provider', 'local']);
  assert.equal(options.ui, true);
  assert.equal(options.port, 8080);
  assert.equal(options.provider, 'local');

  const defaults = parseArgs(['--ui']);
  assert.equal(defaults.ui, true);
  assert.equal(defaults.port, null);

  assert.throws(() => parseArgs(['--ui', '--port', 'abc']), /whole number from 0 to 65535/);
  assert.throws(() => parseArgs(['--ui', '--port', '70000']), /whole number from 0 to 65535/);
  assert.throws(() => parseArgs(['--port']), /needs a value/);

  assert.match(HELP_TEXT, /--ui\s+Start the local web UI/);
  assert.match(HELP_TEXT, /--port <number>\s+Port for the web UI \(default: 4317\)/);

  const errorOutput = capture();
  const code = await main(['--ui', 'do something'], {
    env: {},
    cwd: process.cwd(),
    output: capture().stream,
    errorOutput: errorOutput.stream,
    loadEnv: false,
  });
  assert.equal(code, 1);
  assert.match(errorOutput.text, /--ui cannot be used with a prompt/);
});

test('startUiServer rejects an invalid port and a missing config', async () => {
  await assert.rejects(() => startUiServer({}), /needs a config object/);
  const config = loadConfig({ env: {}, cwd: process.cwd() });
  await assert.rejects(
    () => startUiServer({ config, port: 70000, fetchImpl: makeModelFetch() }),
    /Invalid UI port/,
  );
});
