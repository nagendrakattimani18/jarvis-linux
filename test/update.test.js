import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { HELP_TEXT, main } from '../src/cli.js';
import { REPOSITORY_URL, updateJarvis } from '../src/update.js';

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

async function withTempDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-update-test-'));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test('updateJarvis pulls a fast-forward update and reports the new version', async () => {
  await withTempDir(async (dir) => {
    await fs.mkdir(path.join(dir, '.git'));
    await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify({ version: '0.8.0' }, null, 2));

    const calls = [];
    let head = 'abc1234';
    const git = async (args, options) => {
      calls.push({ args, cwd: options.cwd });
      if (args[0] === 'rev-parse') {
        const current = head;
        return { ok: true, code: 0, stdout: `${current}\n`, stderr: '' };
      }
      if (args[0] === 'pull') {
        head = 'def5678';
        return { ok: true, code: 0, stdout: 'Updating abc1234..def5678\nFast-forward\n', stderr: '' };
      }
      throw new Error(`Unexpected git call: ${args.join(' ')}`);
    };

    const result = await updateJarvis({ rootDir: dir, git, currentVersion: '0.7.0' });
    assert.equal(result.ok, true);
    assert.equal(result.updated, true);
    assert.equal(result.code, 0);
    assert.deepEqual(
      calls.map((call) => call.args),
      [
        ['rev-parse', '--short', 'HEAD'],
        ['pull', '--ff-only'],
        ['rev-parse', '--short', 'HEAD'],
      ],
    );
    assert.ok(calls.every((call) => call.cwd === dir));
    assert.ok(result.lines.some((line) => /from commit abc1234 to def5678/.test(line)));
    assert.ok(result.lines.some((line) => /Version is now 0\.8\.0/.test(line)));
    assert.ok(result.lines.some((line) => /Restart JARVIS to use version 0\.8\.0/.test(line)));
    assert.ok(result.lines.every((line) => !/npm install/i.test(line)));
  });
});

test('updateJarvis reports when JARVIS is already up to date', async () => {
  await withTempDir(async (dir) => {
    await fs.mkdir(path.join(dir, '.git'));
    await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify({ version: '0.8.0' }));
    const git = async (args) => {
      if (args[0] === 'rev-parse') return { ok: true, code: 0, stdout: 'abc1234\n', stderr: '' };
      return { ok: true, code: 0, stdout: 'Already up to date.\n', stderr: '' };
    };
    const result = await updateJarvis({ rootDir: dir, git });
    assert.equal(result.ok, true);
    assert.equal(result.updated, false);
    assert.equal(result.code, 0);
    assert.match(result.lines[0], /already up to date \(version 0\.8\.0, commit abc1234\)/);
  });
});

test('updateJarvis uses npm install when JARVIS is not a git clone', async () => {
  await withTempDir(async (dir) => {
    await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify({ version: '0.8.0' }));
    let gitCalled = false;
    const git = async () => {
      gitCalled = true;
      return { ok: true, code: 0, stdout: '', stderr: '' };
    };
    const npmCalls = [];
    const npm = async (args) => {
      npmCalls.push(args);
      await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify({ version: '0.8.1' }));
      return { ok: true, code: 0, stdout: 'added 1 package\n', stderr: '' };
    };
    const result = await updateJarvis({ rootDir: dir, git, npm, currentVersion: '0.8.0' });
    assert.equal(result.ok, true);
    assert.equal(result.updated, true);
    assert.equal(result.code, 0);
    assert.equal(gitCalled, false);
    assert.deepEqual(npmCalls, [['install', '-g', REPOSITORY_URL]]);
    assert.match(result.lines[0], /Updated JARVIS with npm from version 0\.8\.0 to 0\.8\.1/);
    assert.ok(result.lines.some((line) => /Restart JARVIS to use version 0\.8\.1/.test(line)));
  });
});

test('updateJarvis says already up to date when npm keeps the same version', async () => {
  await withTempDir(async (dir) => {
    await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify({ version: '0.8.1' }));
    const npm = async () => ({ ok: true, code: 0, stdout: '', stderr: '' });
    const result = await updateJarvis({ rootDir: dir, npm });
    assert.equal(result.ok, true);
    assert.equal(result.updated, false);
    assert.equal(result.code, 0);
    assert.match(result.lines[0], /already up to date \(version 0\.8\.1\)/);
  });
});

test('updateJarvis shows npm errors and the manual install command', async () => {
  await withTempDir(async (dir) => {
    const npm = async () => ({ ok: false, code: 1, stdout: '', stderr: 'npm ERR! network request failed' });
    const result = await updateJarvis({ rootDir: dir, npm });
    assert.equal(result.ok, false);
    assert.equal(result.code, 1);
    assert.ok(result.lines.some((line) => /npm ERR! network request failed/.test(line)));
    assert.ok(result.lines.some((line) => line.includes(`npm install -g ${REPOSITORY_URL}`)));
  });
});

test('updateJarvis shows git pull errors with a fix hint', async () => {
  await withTempDir(async (dir) => {
    await fs.mkdir(path.join(dir, '.git'));
    const git = async (args) => {
      if (args[0] === 'rev-parse') return { ok: true, code: 0, stdout: 'abc1234\n', stderr: '' };
      return { ok: false, code: 1, stdout: '', stderr: 'fatal: Not possible to fast-forward, aborting.' };
    };
    const result = await updateJarvis({ rootDir: dir, git });
    assert.equal(result.ok, false);
    assert.equal(result.code, 1);
    assert.ok(result.lines.some((line) => /Not possible to fast-forward/.test(line)));
    assert.ok(result.lines.some((line) => /Commit or remove local changes/.test(line)));
  });
});

test('jarvis --update pulls new commits from a real non-bare git remote', async () => {
  await withTempDir(async (dir) => {
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: 'JARVIS Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'JARVIS Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    };
    const git = (args, cwd) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();

    const remote = path.join(dir, 'remote');
    const work = path.join(dir, 'work');
    await fs.mkdir(remote);
    git(['init', '--quiet'], remote);
    await fs.writeFile(path.join(remote, 'package.json'), `${JSON.stringify({ name: 'jarvis-linux', version: '0.7.0' }, null, 2)}\n`);
    git(['add', '.'], remote);
    git(['commit', '-m', 'Version 0.7.0'], remote);
    git(['clone', '--quiet', remote, work], dir);
    await fs.writeFile(path.join(remote, 'package.json'), `${JSON.stringify({ name: 'jarvis-linux', version: '0.8.0' }, null, 2)}\n`);
    git(['add', '.'], remote);
    git(['commit', '-m', 'Version 0.8.0'], remote);

    const result = await updateJarvis({ rootDir: work, currentVersion: '0.7.0' });
    assert.equal(result.ok, true);
    assert.equal(result.updated, true);
    assert.equal(result.code, 0);
    assert.match(result.lines[0], /^Updated JARVIS from commit [0-9a-f]+ to [0-9a-f]+\.$/);
    assert.ok(result.lines.some((line) => /Version is now 0\.8\.0/.test(line)));

    const updated = JSON.parse(await fs.readFile(path.join(work, 'package.json'), 'utf8'));
    assert.equal(updated.version, '0.8.0');
  });
});

test('jarvis --update fast-forwards local edits already included in upstream', async () => {
  await withTempDir(async (dir) => {
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: 'JARVIS Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'JARVIS Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    };
    const git = (args, cwd) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
    const remote = path.join(dir, 'remote');
    const work = path.join(dir, 'work');
    await fs.mkdir(remote);
    git(['init', '--quiet'], remote);
    const oldPackage = `${JSON.stringify({ name: 'jarvis-linux', version: '0.7.0' }, null, 2)}\n`;
    const newPackage = `${JSON.stringify({ name: 'jarvis-linux', version: '0.8.0' }, null, 2)}\n`;
    await fs.writeFile(path.join(remote, 'package.json'), oldPackage);
    git(['add', '.'], remote);
    git(['commit', '-m', 'Version 0.7.0'], remote);
    git(['clone', '--quiet', remote, work], dir);
    await fs.writeFile(path.join(remote, 'package.json'), newPackage);
    git(['add', '.'], remote);
    git(['commit', '-m', 'Version 0.8.0'], remote);

    await fs.writeFile(path.join(work, 'package.json'), newPackage);
    assert.equal(git(['status', '--porcelain'], work).includes('package.json'), true);

    const result = await updateJarvis({ rootDir: work, currentVersion: '0.7.0' });
    assert.equal(result.ok, true);
    assert.equal(result.updated, true);
    assert.ok(result.lines.some((line) => /Version is now 0\.8\.0/.test(line)));
    assert.equal(JSON.parse(await fs.readFile(path.join(work, 'package.json'), 'utf8')).version, '0.8.0');
    assert.equal(git(['status', '--porcelain'], work), '');
    assert.equal(git(['stash', 'list'], work), '');
  });
});

test('jarvis --update calls the updater, prints its lines, and rejects a prompt', async () => {
  assert.match(HELP_TEXT, /--update\s+Pull the latest JARVIS updates from GitHub/);

  const output = capture();
  let seen = null;
  const code = await main(['--update'], {
    env: {},
    cwd: process.cwd(),
    output: output.stream,
    errorOutput: capture().stream,
    loadEnv: false,
    updateJarvis: async (options) => {
      seen = options;
      return { ok: true, updated: false, code: 0, lines: ['JARVIS is already up to date.'] };
    },
  });
  assert.equal(code, 0);
  assert.equal(seen.currentVersion, '0.8.1');
  assert.match(output.text, /JARVIS is already up to date\./);

  const errorOutput = capture();
  const failCode = await main(['--update'], {
    env: {},
    cwd: process.cwd(),
    output: capture().stream,
    errorOutput: errorOutput.stream,
    loadEnv: false,
    updateJarvis: async () => ({ ok: false, updated: false, code: 1, lines: ['Cannot update JARVIS.'] }),
  });
  assert.equal(failCode, 1);
  assert.match(errorOutput.text, /Cannot update JARVIS\./);

  const promptError = capture();
  const promptCode = await main(['--update', 'do a task'], {
    env: {},
    cwd: process.cwd(),
    output: capture().stream,
    errorOutput: promptError.stream,
    loadEnv: false,
  });
  assert.equal(promptCode, 1);
  assert.match(promptError.text, /--update cannot be used with a prompt/);
});
