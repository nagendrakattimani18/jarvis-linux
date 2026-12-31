import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { createHistory, runAgentTurn } from '../src/agent.js';
import {
  BASE_TOOL_NAMES,
  createSubagent,
  deleteSubagent,
  executeSubagentTool,
  loadSubagents,
  subagentsPath,
  updateSubagent,
} from '../src/subagents.js';

async function withTempDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-subagents-test-'));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

function jsonReply(data) {
  return { ok: true, status: 200, text: async () => JSON.stringify(data) };
}

function reply(content) {
  return { choices: [{ message: { role: 'assistant', content } }] };
}

function toolCallReply(id, name, args) {
  return {
    choices: [
      {
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id,
              type: 'function',
              function: { name, arguments: JSON.stringify(args) },
            },
          ],
        },
      },
    ],
  };
}

test('sub-agent store creates, slugifies, saves, loads, and deletes saved agents', async () => {
  await withTempDir(async (dir) => {
    const file = path.join(dir, 'state', 'subagents.json');
    const config = loadConfig({ env: { JARVIS_SUBAGENTS_FILE: file }, cwd: dir });
    assert.equal(subagentsPath(config), file);
    assert.deepEqual(await loadSubagents(config), []);

    const created = await createSubagent(config, {
      name: 'Code Reviewer',
      description: 'Reviews code for bugs',
      instructions: 'Read the files and report bugs with line numbers.',
      tools: ['read_file', 'list_dir', 'read_file'],
      model: 'gpt-4o-mini',
    });
    assert.deepEqual(created, {
      name: 'code-reviewer',
      description: 'Reviews code for bugs',
      instructions: 'Read the files and report bugs with line numbers.',
      tools: ['read_file', 'list_dir'],
      model: 'gpt-4o-mini',
    });

    const saved = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.equal(saved.version, 1);
    assert.equal(saved.subagents.length, 1);
    assert.equal(saved.subagents[0].name, 'code-reviewer');

    const second = await createSubagent(config, {
      name: 'Researcher',
      description: 'Finds facts in files',
      instructions: 'Search files and report facts with sources.',
    });
    assert.equal(second.name, 'researcher');
    assert.deepEqual(second.tools, BASE_TOOL_NAMES);
    assert.equal(second.model, '');

    const loaded = await loadSubagents(config);
    assert.deepEqual(loaded.map((agent) => agent.name), ['code-reviewer', 'researcher']);

    await assert.rejects(
      () =>
        createSubagent(config, {
          name: 'Code Reviewer',
          description: 'Again',
          instructions: 'Again.',
        }),
      /already exists/,
    );
    await assert.rejects(
      () => createSubagent(config, { name: '!!!', description: 'x', instructions: 'y' }),
      /name is required/,
    );
    await assert.rejects(
      () => createSubagent(config, { name: 'x', instructions: 'y' }),
      /description is required/,
    );
    await assert.rejects(
      () => createSubagent(config, { name: 'x', description: 'y' }),
      /instructions are required/,
    );
    await assert.rejects(
      () => createSubagent(config, { name: 'x', description: 'y', instructions: 'z', tools: 'shell' }),
      /tools must be a list/,
    );
    await assert.rejects(
      () => createSubagent(config, { name: 'x', description: 'y', instructions: 'z', tools: ['run_subagent'] }),
      /Unknown tool "run_subagent"/,
    );
    await assert.rejects(
      () => createSubagent(config, { name: 'x', description: 'y', instructions: 'z', tools: [] }),
      /at least one tool/,
    );
    await assert.rejects(
      () => createSubagent(config, { name: 'x', description: 'y', instructions: 'z', model: 'm'.repeat(201) }),
      /model name is too long/,
    );

    const updated = await updateSubagent(config, 'Code Reviewer', {
      description: 'Reviews code and tests',
      tools: ['read_file'],
    });
    assert.deepEqual(updated, {
      name: 'code-reviewer',
      description: 'Reviews code and tests',
      instructions: 'Read the files and report bugs with line numbers.',
      tools: ['read_file'],
      model: 'gpt-4o-mini',
    });
    const clearedModel = await updateSubagent(config, 'code-reviewer', {
      instructions: 'Check tests too.',
      model: '',
    });
    assert.equal(clearedModel.instructions, 'Check tests too.');
    assert.equal(clearedModel.description, 'Reviews code and tests');
    assert.deepEqual(clearedModel.tools, ['read_file']);
    assert.equal(clearedModel.model, '');
    assert.equal((await loadSubagents(config)).find((agent) => agent.name === 'code-reviewer').model, '');

    await assert.rejects(() => updateSubagent(config, 'code-reviewer', {}), /at least one field/);
    await assert.rejects(() => updateSubagent(config, 'code-reviewer', { description: '  ' }), /description is required/);
    await assert.rejects(() => updateSubagent(config, 'code-reviewer', { tools: [] }), /at least one tool/);
    await assert.rejects(() => updateSubagent(config, 'nope', { description: 'x' }), /not found/);

    const removed = await deleteSubagent(config, 'Code Reviewer');
    assert.equal(removed.name, 'code-reviewer');
    assert.deepEqual((await loadSubagents(config)).map((agent) => agent.name), ['researcher']);
    await assert.rejects(() => deleteSubagent(config, 'code-reviewer'), /not found/);

    await fs.writeFile(file, '{broken json', 'utf8');
    await assert.rejects(() => loadSubagents(config), /not valid JSON/);
  });
});

test('sub-agent tools create, list, validate, and delete agents without calling the model', async () => {
  await withTempDir(async (dir) => {
    const config = loadConfig({
      env: { JARVIS_SUBAGENTS_FILE: path.join(dir, 'subagents.json') },
      cwd: dir,
    });
    const ctx = {
      config,
      fetchImpl: async () => {
        throw new Error('The model must not be called in this test.');
      },
      runAgentTurn: async () => {
        throw new Error('A sub-agent must not run in this test.');
      },
    };

    const invalid = await executeSubagentTool('create_subagent', { name: 'Empty' }, ctx);
    assert.match(invalid.error, /description is required/);

    const created = await executeSubagentTool(
      'create_subagent',
      { name: 'Researcher', description: 'Finds facts', instructions: 'Report facts with sources.' },
      ctx,
    );
    assert.equal(created.ok, true);
    assert.equal(created.agent.name, 'researcher');
    assert.deepEqual(created.agent.tools, BASE_TOOL_NAMES);
    assert.equal(created.agent.model, null);

    const updated = await executeSubagentTool(
      'update_subagent',
      { name: 'researcher', description: 'Finds facts in docs', tools: ['read_file'], model: 'fast-model' },
      ctx,
    );
    assert.equal(updated.ok, true);
    assert.equal(updated.agent.description, 'Finds facts in docs');
    assert.equal(updated.agent.instructions, 'Report facts with sources.');
    assert.deepEqual(updated.agent.tools, ['read_file']);
    assert.equal(updated.agent.model, 'fast-model');
    const badUpdate = await executeSubagentTool('update_subagent', { name: 'researcher' }, ctx);
    assert.match(badUpdate.error, /at least one field/);

    const listed = await executeSubagentTool('list_subagents', {}, ctx);
    assert.equal(listed.ok, true);
    assert.equal(listed.count, 1);
    assert.equal(listed.subagents[0].name, 'researcher');
    assert.equal('instructions' in listed.subagents[0], false);

    const missingName = await executeSubagentTool('run_subagent', { task: 'Do work' }, ctx);
    assert.match(missingName.error, /name is required/);
    const missingTask = await executeSubagentTool('run_subagent', { name: 'researcher', task: '  ' }, ctx);
    assert.match(missingTask.error, /task is required/);
    const missingAgent = await executeSubagentTool('run_subagent', { name: 'nope', task: 'Do work' }, ctx);
    assert.match(missingAgent.error, /Sub-agent "nope" not found/);
    assert.match(missingAgent.error, /researcher/);

    const deleted = await executeSubagentTool('delete_subagent', { name: 'researcher' }, ctx);
    assert.deepEqual(deleted, { ok: true, deleted: 'researcher' });
    const again = await executeSubagentTool('delete_subagent', { name: 'researcher' }, ctx);
    assert.match(again.error, /not found/);
    assert.equal((await executeSubagentTool('list_subagents', {}, ctx)).count, 0);

    const unknown = await executeSubagentTool('nope', {}, ctx);
    assert.match(unknown.error, /Unknown sub-agent tool/);
  });
});

test('agent can create and run a sub-agent with its own instructions and tool list', async () => {
  await withTempDir(async (dir) => {
    const config = loadConfig({
      env: { JARVIS_SUBAGENTS_FILE: path.join(dir, 'subagents.json') },
      cwd: dir,
    });
    const bodies = [];
    let parentCalls = 0;
    let nestedCalls = 0;

    const fakeFetch = async (url, options) => {
      const body = JSON.parse(options.body);
      bodies.push(body);
      const names = body.tools.map((tool) => tool.function.name);
      const isNested = !names.includes('run_subagent');

      if (!isNested) {
        parentCalls += 1;
        if (parentCalls === 1) {
          return jsonReply(
            toolCallReply('p1', 'create_subagent', {
              name: 'Helper',
              description: 'Runs shell work',
              instructions: 'Use shell to echo the task and report the output.',
              tools: ['shell'],
            }),
          );
        }
        if (parentCalls === 2) {
          return jsonReply(toolCallReply('p2', 'run_subagent', { name: 'helper', task: 'Print sub-agent-ok' }));
        }
        return jsonReply(reply('Parent done.'));
      }

      nestedCalls += 1;
      assert.deepEqual(names, ['shell']);
      assert.match(body.messages[0].content, /sub-agent "helper"/);
      assert.match(body.messages[0].content, /Use shell to echo the task/);
      if (nestedCalls === 1) {
        assert.equal(body.messages.length, 2);
        assert.equal(body.messages[1].content, 'Print sub-agent-ok');
        return jsonReply(
          toolCallReply('n1', 'shell', { command: `node -e "console.log('sub-agent-ok')"` }),
        );
      }
      assert.equal(body.messages.length, 4);
      assert.equal(body.messages.at(-1).role, 'tool');
      assert.match(body.messages.at(-1).content, /sub-agent-ok/);
      return jsonReply(reply('Sub printed sub-agent-ok.'));
    };

    const events = [];
    const result = await runAgentTurn(createHistory(config), 'Use a helper to print the word', {
      config,
      fetchImpl: fakeFetch,
      onToolCall: (call) => events.push(`call:${call.name}`),
      onToolResult: (call) => events.push(`result:${call.name}`),
    });

    assert.equal(result.content, 'Parent done.');
    assert.equal(result.steps, 3);
    assert.equal(parentCalls, 3);
    assert.equal(nestedCalls, 2);
    assert.deepEqual(events, [
      'call:create_subagent',
      'result:create_subagent',
      'call:run_subagent',
      'result:run_subagent',
    ]);

    const parentTools = bodies[0].tools.map((tool) => tool.function.name);
    for (const name of [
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
    ]) {
      assert.ok(parentTools.includes(name), `parent tools are missing ${name}`);
    }

    const parentRunResult = JSON.parse(bodies[4].messages.at(-1).content);
    assert.equal(parentRunResult.ok, true);
    assert.equal(parentRunResult.agent, 'helper');
    assert.equal(parentRunResult.model, 'qwen2.5-coder:7b');
    assert.equal(parentRunResult.reply, 'Sub printed sub-agent-ok.');
    assert.equal(parentRunResult.steps, 2);
    assert.deepEqual(parentRunResult.tools_used, ['shell']);

    const saved = JSON.parse(await fs.readFile(path.join(dir, 'subagents.json'), 'utf8'));
    assert.equal(saved.subagents.length, 1);
    assert.equal(saved.subagents[0].name, 'helper');
    assert.deepEqual(saved.subagents[0].tools, ['shell']);
  });
});

test('a sub-agent uses its own model setting when one is saved', async () => {
  await withTempDir(async (dir) => {
    const config = loadConfig({
      env: { JARVIS_SUBAGENTS_FILE: path.join(dir, 'subagents.json') },
      cwd: dir,
    });
    await createSubagent(config, {
      name: 'Writer',
      description: 'Writes short notes',
      instructions: 'Write a short note.',
      tools: ['write_file'],
      model: 'small-model',
    });

    const seenModels = [];
    const fakeFetch = async (url, options) => {
      const body = JSON.parse(options.body);
      seenModels.push({ model: body.model, tools: body.tools.map((tool) => tool.function.name) });
      return jsonReply(reply('Note written.'));
    };
    const ctx = { config, fetchImpl: fakeFetch, runAgentTurn };
    const result = await executeSubagentTool('run_subagent', { name: 'writer', task: 'Write a note.' }, ctx);

    assert.equal(result.ok, true);
    assert.equal(result.model, 'small-model');
    assert.equal(result.reply, 'Note written.');
    assert.equal(result.steps, 1);
    assert.deepEqual(seenModels, [{ model: 'small-model', tools: ['write_file'] }]);
  });
});
