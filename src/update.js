import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const REPOSITORY_URL = 'https://github.com/nagendrakattimani18/jarvis-linux.git';
const GIT_TIMEOUT_MS = 120000;
const NPM_TIMEOUT_MS = 180000;

export function runGit(args, { cwd = PACKAGE_ROOT, timeoutMs = GIT_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
    execFile('git', args, { cwd, timeout: timeoutMs, maxBuffer: 1024 * 1024, env }, (error, stdout, stderr) => {
      if (error) {
        const detail = [String(stderr || '').trim(), error.message].filter(Boolean).join('\n');
        resolve({
          ok: false,
          code: typeof error.code === 'number' ? error.code : 1,
          stdout: String(stdout || ''),
          stderr: detail,
        });
        return;
      }
      resolve({ ok: true, code: 0, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

export function runNpm(args, { timeoutMs = NPM_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    const env = { ...process.env, npm_config_yes: 'true' };
    execFile('npm', args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, env }, (error, stdout, stderr) => {
      if (error) {
        const detail = [String(stderr || '').trim(), String(stdout || '').trim(), error.message].filter(Boolean).join('\n');
        resolve({
          ok: false,
          code: typeof error.code === 'number' ? error.code : 1,
          stdout: String(stdout || ''),
          stderr: detail,
        });
        return;
      }
      resolve({ ok: true, code: 0, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

function readVersion(rootDir) {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
    return typeof data.version === 'string' && data.version.trim() ? data.version.trim() : null;
  } catch {
    return null;
  }
}

async function updateWithNpm({ rootDir, npm, currentVersion, timeoutMs }) {
  const before = readVersion(rootDir);
  const install = await npm(['install', '-g', REPOSITORY_URL], { timeoutMs });
  if (!install.ok) {
    const detail = (install.stderr || install.stdout || 'npm install failed').trim();
    return {
      ok: false,
      updated: false,
      code: 1,
      lines: [
        `Cannot update JARVIS with npm from ${rootDir}:`,
        ...detail.split(/\r?\n/).map((line) => `  ${line}`),
        'Check your network and npm access, then run "jarvis --update" again.',
        'To install the latest version by hand, run:',
        `  npm install -g ${REPOSITORY_URL}`,
      ],
    };
  }

  const after = readVersion(rootDir);
  if (before && after && before === after) {
    return {
      ok: true,
      updated: false,
      code: 0,
      lines: [`JARVIS is already up to date (version ${after}).`],
    };
  }

  const lines = [`Updated JARVIS with npm${before && after ? ` from version ${before} to ${after}` : after ? ` to version ${after}` : ''}.`];
  if (currentVersion && after && after !== currentVersion) {
    lines.push(`Restart JARVIS to use version ${after}.`);
  }
  return { ok: true, updated: true, code: 0, lines };
}

export async function updateJarvis({
  rootDir = PACKAGE_ROOT,
  git = runGit,
  npm = runNpm,
  currentVersion = null,
  timeoutMs = GIT_TIMEOUT_MS,
} = {}) {
  if (!fs.existsSync(path.join(rootDir, '.git'))) {
    return updateWithNpm({ rootDir, npm, currentVersion, timeoutMs: Math.max(timeoutMs, NPM_TIMEOUT_MS) });
  }

  const run = (args) => git(args, { cwd: rootDir, timeoutMs });

  const before = await run(['rev-parse', '--short', 'HEAD']);
  let pull = await run(['pull', '--ff-only']);
  let stashWarning = '';
  if (!pull.ok && /local changes to the following files would be overwritten/i.test(pull.stderr || '')) {
    const [upstream, status] = await Promise.all([
      run(['rev-parse', '--verify', '@{upstream}']),
      run(['status', '--porcelain', '--untracked-files=all']),
    ]);
    const hasUntracked = status.ok && status.stdout.split(/\r?\n/).some((line) => line.startsWith('??'));
    if (upstream.ok && status.ok && status.stdout.trim() && !hasUntracked) {
      const localMatchesUpstream = await run(['diff', '--quiet', upstream.stdout.trim(), '--']);
      if (localMatchesUpstream.ok) {
        const stash = await run(['stash', 'push', '--message', 'jarvis update: local files already match upstream']);
        if (stash.ok && !/No local changes to save/i.test(stash.stdout)) {
          pull = await run(['pull', '--ff-only']);
          if (pull.ok) {
            const drop = await run(['stash', 'drop', 'stash@{0}']);
            if (!drop.ok) stashWarning = 'The update succeeded, but a redundant local-change backup remains in git stash.';
          } else {
            const restore = await run(['stash', 'pop']);
            if (!restore.ok) {
              stashWarning = 'The update failed; the saved local changes remain in git stash and can be restored with "git stash pop".';
            }
          }
        }
      }
    }
  }
  if (!pull.ok) {
    const detail = (pull.stderr || pull.stdout || 'git pull failed').trim();
    return {
      ok: false,
      updated: false,
      code: 1,
      lines: [
        `Cannot update JARVIS in ${rootDir}:`,
        ...detail.split(/\r?\n/).map((line) => `  ${line}`),
        ...(stashWarning ? [`  ${stashWarning}`] : []),
        'Commit or remove local changes, check your network and git access, then run "jarvis --update" again.',
        'If you installed JARVIS with npm instead of git, run:',
        `  npm install -g ${REPOSITORY_URL}`,
      ],
    };
  }

  const after = await run(['rev-parse', '--short', 'HEAD']);
  const beforeSha = before.ok ? before.stdout.trim() : '';
  const afterSha = after.ok ? after.stdout.trim() : '';

  if (beforeSha && afterSha && beforeSha === afterSha) {
    const version = readVersion(rootDir) || currentVersion;
    const detail = [version ? `version ${version}` : null, afterSha ? `commit ${afterSha}` : null].filter(Boolean).join(', ');
    return {
      ok: true,
      updated: false,
      code: 0,
      lines: [`JARVIS is already up to date${detail ? ` (${detail})` : ''}.`],
    };
  }

  const version = readVersion(rootDir);
  const lines = [
    `Updated JARVIS${beforeSha && afterSha ? ` from commit ${beforeSha} to ${afterSha}` : ''}.`,
  ];
  if (stashWarning) lines.push(stashWarning);
  if (version) lines.push(`Version is now ${version}.`);
  if (currentVersion && version && version !== currentVersion) {
    lines.push(`Restart JARVIS to use version ${version}.`);
  }
  lines.push('If you use a global install (npm install -g), run "npm install -g ." in the folder again.');
  return { ok: true, updated: true, code: 0, lines };
}
