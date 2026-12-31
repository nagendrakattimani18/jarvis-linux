import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, loadDotEnv } from '../src/config.js';
import { chatCompletion } from '../src/providers.js';
import { createHistory, normalizeToolCalls, runAgentTurn } from '../src/agent.js';
import { executeTool, toolDefinitions } from '../src/tools.js';

async function withTempDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-linux-test-'));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

function jsonReply(data) {
  return { ok: true, status: 200, text: async () => JSON.stringify(data) };
}

test('config defaults to the local Ollama-compatible endpoint', () => {
  const config = loadConfig({ env: {}, cwd: '/tmp/example' });
  assert.equal(config.provider, 'local');
  assert.equal(config.baseUrl, 'http://127.0.0.1:11434/v1');
  assert.equal(config.model, 'qwen2.5-coder:7b');
  assert.equal(config.apiKey, '');
  assert.equal(config.cwd, path.resolve('/tmp/example'));
  assert.equal(config.maxSteps, 20);
  assert.ok(config.maxOutputChars > 0);
});

test('config requires an API key in api mode and accepts API settings', () => {
  assert.throws(
    () => loadConfig({ env: { JARVIS_PROVIDER: 'api' }, cwd: '/tmp' }),
    /JARVIS_API_KEY is not set/,
  );

  const config = loadConfig({
    env: {
      JARVIS_PROVIDER: 'api',
      JARVIS_API_KEY: 'test-key',
      JARVIS_API_BASE_URL: 'https://example.test/v1/',
      JARVIS_API_MODEL: 'my-model',
    },
    cwd: '/tmp/example',
  });
  assert.equal(config.provider, 'api');
  assert.equal(config.baseUrl, 'https://example.test/v1');
  assert.equal(config.model, 'my-model');
  assert.equal(config.apiKey, 'test-key');

  const local = loadConfig({
    env: { JARVIS_LOCAL_MODEL: 'llama3.2', JARVIS_LOCAL_BASE_URL: 'http://localhost:8080/v1/' },
    cwd: '/tmp/example',
  });
  assert.equal(local.model, 'llama3.2');
  assert.equal(local.baseUrl, 'http://localhost:8080/v1');
  assert.throws(() => loadConfig({ env: { JARVIS_PROVIDER: 'other' } }), /Unknown provider/);
});

test('.env values load only when the variable is not already set', async () => {
  await withTempDir(async (dir) => {
    const envPath = path.join(dir, '.env');
    await fs.writeFile(
      envPath,
      '# comment\nexport JARVIS_PROVIDER=api\nJARVIS_API_KEY="from-file"\nJARVIS_API_MODEL=file-model\n',
    );
    const env = { JARVIS_PROVIDER: 'local' };
    loadDotEnv(envPath, env);
    assert.equal(env.JARVIS_PROVIDER, 'local');
    assert.equal(env.JARVIS_API_KEY, 'from-file');
    assert.equal(env.JARVIS_API_MODEL, 'file-model');
  });
});

test('local provider calls the local chat endpoint without an auth header', async () => {
  const config = loadConfig({ env: {}, cwd: process.cwd() });
  let seen;
  const fakeFetch = async (url, options) => {
    seen = { url, options };
    return jsonReply({ model: 'local-model', choices: [{ message: { role: 'assistant', content: 'hi' } }] });
  };

  const reply = await chatCompletion({
    config,
    messages: [{ role: 'user', content: 'hi' }],
    tools: toolDefinitions,
    fetchImpl: fakeFetch,
  });

  assert.equal(seen.url, 'http://127.0.0.1:11434/v1/chat/completions');
  assert.equal(seen.options.method, 'POST');
  assert.equal('Authorization' in seen.options.headers, false);
  const body = JSON.parse(seen.options.body);
  assert.equal(body.model, config.model);
  assert.equal(body.stream, false);
  assert.equal(body.tool_choice, undefined);
  assert.ok(body.tools.some((tool) => tool.function.name === 'shell'));
  assert.equal(reply.message.content, 'hi');
});

test('api provider sends the bearer token and reports API errors', async () => {
  const config = loadConfig({
    env: {
      JARVIS_PROVIDER: 'api',
      JARVIS_API_KEY: 'secret-key',
      JARVIS_API_BASE_URL: 'https://api.example.test/v1',
      JARVIS_API_MODEL: 'api-model',
    },
    cwd: process.cwd(),
  });

  let seen;
  const fakeFetch = async (url, options) => {
    seen = { url, options };
    return jsonReply({ choices: [{ message: { role: 'assistant', content: 'from api' } }] });
  };
  await chatCompletion({
    config,
    messages: [{ role: 'user', content: 'hi' }],
    tools: toolDefinitions,
    fetchImpl: fakeFetch,
  });
  assert.equal(seen.url, 'https://api.example.test/v1/chat/completions');
  assert.equal(seen.options.headers.Authorization, 'Bearer secret-key');

  const failingFetch = async () => ({
    ok: false,
    status: 401,
    text: async () => JSON.stringify({ error: { message: 'bad key' } }),
  });
  await assert.rejects(
    () =>
      chatCompletion({
        config,
        messages: [{ role: 'user', content: 'hi' }],
        tools: toolDefinitions,
        fetchImpl: failingFetch,
      }),
    /Model API error 401: bad key/,
  );
});

test('file tools read, write, and list files without a sandbox', async () => {
  await withTempDir(async (dir) => {
    const config = loadConfig({ env: {}, cwd: dir });

    const nested = path.join(dir, 'nested', 'hello.txt');
    const write = await executeTool('write_file', { path: nested, content: 'one\ntwo\nthree' }, config);
    assert.equal(write.ok, true);
    assert.equal(write.bytes, 13);
    assert.equal(await fs.readFile(nested, 'utf8'), 'one\ntwo\nthree');

    const read = await executeTool('read_file', { path: nested, start_line: 2, end_line: 3 }, config);
    assert.equal(read.ok, true);
    assert.equal(read.content, 'two\nthree');
    assert.equal(read.total_lines, 3);
    assert.equal(read.returned_lines, 2);
    assert.equal(read.truncated, false);

    const relative = await executeTool('write_file', { path: 'note.txt', content: 'relative path' }, config);
    assert.equal(relative.path, path.join(dir, 'note.txt'));

    const outside = path.join(os.tmpdir(), `jarvis-outside-${process.pid}.txt`);
    const outsideWrite = await executeTool('write_file', { path: outside, content: 'outside cwd' }, config);
    try {
      assert.equal(outsideWrite.ok, true);
      const outsideRead = await executeTool('read_file', { path: outside }, config);
      assert.equal(outsideRead.content, 'outside cwd');
    } finally {
      await fs.rm(outside, { force: true });
    }

    const list = await executeTool('list_dir', { path: dir }, config);
    assert.equal(list.ok, true);
    assert.deepEqual(
      list.entries.map((entry) => entry.name),
      ['nested', 'note.txt'],
    );
    assert.equal(list.entries[0].type, 'dir');
    assert.equal(list.entries[1].type, 'file');

    const missing = await executeTool('read_file', { path: path.join(dir, 'missing.txt') }, config);
    assert.match(missing.error, /ENOENT/);
    const unknown = await executeTool('nope', {}, config);
    assert.match(unknown.error, /Unknown tool/);
  });
});

test('edit_file replaces exact text, stops on bad matches, and supports replace_all', async () => {
  await withTempDir(async (dir) => {
    const config = loadConfig({ env: {}, cwd: dir });
    const file = path.join(dir, 'code.txt');
    await fs.writeFile(file, 'line one\nconst a = 1;\nline three\nconst b = 1;\n', 'utf8');

    const edit = await executeTool(
      'edit_file',
      { path: 'code.txt', old_text: 'const a = 1;', new_text: 'const a = 2;' },
      config,
    );
    assert.equal(edit.ok, true);
    assert.equal(edit.path, file);
    assert.equal(edit.replacements, 1);
    assert.equal(edit.first_line, 2);
    assert.equal(await fs.readFile(file, 'utf8'), 'line one\nconst a = 2;\nline three\nconst b = 1;\n');

    const missing = await executeTool(
      'edit_file',
      { path: 'code.txt', old_text: 'not in the file', new_text: 'x' },
      config,
    );
    assert.match(missing.error, /old_text was not found/);

    const duplicate = await executeTool(
      'edit_file',
      { path: 'code.txt', old_text: 'line ', new_text: 'row ' },
      config,
    );
    assert.match(duplicate.error, /matches 2 places/);
    assert.equal(await fs.readFile(file, 'utf8'), 'line one\nconst a = 2;\nline three\nconst b = 1;\n');

    const all = await executeTool(
      'edit_file',
      { path: 'code.txt', old_text: 'line ', new_text: 'row ', replace_all: true },
      config,
    );
    assert.equal(all.ok, true);
    assert.equal(all.replacements, 2);
    assert.equal(all.first_line, 1);
    assert.equal(await fs.readFile(file, 'utf8'), 'row one\nconst a = 2;\nrow three\nconst b = 1;\n');

    const remove = await executeTool(
      'edit_file',
      { path: 'code.txt', old_text: 'const b = 1;\n', new_text: '' },
      config,
    );
    assert.equal(remove.ok, true);
    assert.equal(await fs.readFile(file, 'utf8'), 'row one\nconst a = 2;\nrow three\n');

    const same = await executeTool(
      'edit_file',
      { path: 'code.txt', old_text: 'row', new_text: 'row' },
      config,
    );
    assert.match(same.error, /same/);
    const emptyOld = await executeTool('edit_file', { path: 'code.txt', old_text: '', new_text: 'x' }, config);
    assert.match(emptyOld.error, /old_text is required/);
    const badNew = await executeTool('edit_file', { path: 'code.txt', old_text: 'row', new_text: 5 }, config);
    assert.match(badNew.error, /new_text must be a string/);
    const noFile = await executeTool('edit_file', { path: 'nope.txt', old_text: 'a', new_text: 'b' }, config);
    assert.match(noFile.error, /ENOENT/);

    const binaryPath = path.join(dir, 'bin.dat');
    await fs.writeFile(binaryPath, Buffer.from([0x61, 0x00, 0x62]));
    const binary = await executeTool('edit_file', { path: binaryPath, old_text: 'a', new_text: 'b' }, config);
    assert.match(binary.error, /binary/);
  });
});

test('shell tool runs real commands and returns output and exit codes', async () => {
  await withTempDir(async (dir) => {
    const config = loadConfig({ env: {}, cwd: dir });

    const good = await executeTool('shell', { command: `node -e "console.log('jarvis-shell-ok')"` }, config);
    assert.equal(good.ok, true);
    assert.equal(good.exit_code, 0);
    assert.match(good.stdout, /jarvis-shell-ok/);
    assert.equal(good.timed_out, false);

    const bad = await executeTool('shell', { command: 'node -e "process.exit(3)"' }, config);
    assert.equal(bad.ok, false);
    assert.equal(bad.exit_code, 3);

    const created = await executeTool('shell', { command: 'node -e "require(\'fs\').writeFileSync(\'made-by-shell.txt\', \'ok\')"' }, config);
    assert.equal(created.ok, true);
    assert.equal(await fs.readFile(path.join(dir, 'made-by-shell.txt'), 'utf8'), 'ok');
  });
});

test('agent executes tool calls, sends results back, and returns the final answer', async () => {
  await withTempDir(async (dir) => {
    const config = loadConfig({ env: {}, cwd: dir });
    const requests = [];
    const replies = [
      {
        choices: [
          {
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: 'call_1',
                  type: 'function',
                  function: {
                    name: 'write_file',
                    arguments: JSON.stringify({ path: 'agent.txt', content: 'made by agent' }),
                  },
                },
              ],
            },
          },
        ],
      },
      { choices: [{ message: { role: 'assistant', content: 'I wrote agent.txt.' } }] },
    ];

    const fakeFetch = async (url, options) => {
      requests.push(JSON.parse(options.body));
      return jsonReply(replies.shift());
    };
    const events = [];
    const history = createHistory(config);

    const result = await runAgentTurn(history, 'create agent.txt', {
      config,
      fetchImpl: fakeFetch,
      onToolCall: (call) => events.push(`call:${call.name}`),
      onToolResult: (call, output) => events.push(`result:${call.name}:${output.ok}`),
    });

    assert.equal(result.content, 'I wrote agent.txt.');
    assert.equal(result.steps, 2);
    assert.equal(await fs.readFile(path.join(dir, 'agent.txt'), 'utf8'), 'made by agent');
    assert.deepEqual(events, ['call:write_file', 'result:write_file:true']);

    assert.equal(requests.length, 2);
    assert.equal(requests[0].messages[0].role, 'system');
    assert.match(requests[0].messages[0].content, /FULL ACCESS/);
    assert.ok(requests[0].tools.some((tool) => tool.function.name === 'shell'));
    assert.equal(requests[0].tool_choice, undefined);

    const assistant = requests[1].messages.find((message) => message.role === 'assistant');
    assert.equal(assistant.tool_calls[0].id, 'call_1');
    assert.equal(assistant.tool_calls[0].function.name, 'write_file');
    const toolMessage = requests[1].messages.find((message) => message.role === 'tool');
    assert.equal(toolMessage.tool_call_id, 'call_1');
    assert.match(toolMessage.content, /"ok":true/);
    assert.equal(history.at(-1).role, 'assistant');
    assert.equal(history.at(-1).content, 'I wrote agent.txt.');
  });
});

test('normalizeToolCalls accepts both object and JSON-string arguments', () => {
  const calls = normalizeToolCalls({
    tool_calls: [
      { function: { name: 'list_dir', arguments: { path: '/tmp' } } },
      { id: 'fixed_id', function: { name: 'read_file', arguments: '{"path":"a.txt"}' } },
    ],
  });
  assert.equal(calls.length, 2);
  assert.match(calls[0].id, /^call_/);
  assert.deepEqual(calls[0].arguments, { path: '/tmp' });
  assert.equal(calls[0].argumentError, null);
  assert.equal(calls[1].id, 'fixed_id');
  assert.deepEqual(calls[1].arguments, { path: 'a.txt' });
});

test('agent stops at max steps and returns argument errors to the model', async () => {
  await withTempDir(async (dir) => {
    const config = loadConfig({ env: { JARVIS_MAX_STEPS: '1' }, cwd: dir });
    const requests = [];
    const fakeFetch = async (url, options) => {
      requests.push(JSON.parse(options.body));
      return jsonReply({
        choices: [
          {
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                { id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{not valid json' } },
              ],
            },
          },
        ],
      });
    };

    const history = createHistory(config);
    await assert.rejects(
      () => runAgentTurn(history, 'loop', { config, fetchImpl: fakeFetch }),
      (error) => error.code === 'MAX_STEPS',
    );
    assert.equal(requests.length, 1);
    const toolMessage = history.find((message) => message.role === 'tool');
    assert.match(toolMessage.content, /Invalid JSON in tool arguments/);
  });
});
