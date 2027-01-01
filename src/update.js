import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const REPOSITORY_URL = 'https://github.com/nagendrakattimani18/jarvis-linux.git';
const GIT_TIMEOUT_MS = 120000;

export function runGit(args, { cwd = PACKAGE_ROOT, timeoutMs = GIT_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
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

function readVersion(rootDir) {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
    return typeof data.version === 'string' && data.version.trim() ? data.version.trim() : null;
  } catch {
    return null;
  }
}

export async function updateJarvis({
  rootDir = PACKAGE_ROOT,
  git = runGit,
  currentVersion = null,
  timeoutMs = GIT_TIMEOUT_MS,
} = {}) {
  if (!fs.existsSync(path.join(rootDir, '.git'))) {
    return {
      ok: false,
      updated: false,
      code: 1,
      lines: [
        `JARVIS is not a git clone: ${rootDir}`,
        'To install the latest version, run:',
        `  npm install -g ${REPOSITORY_URL}`,
      ],
    };
  }

  const run = (args) => git(args, { cwd: rootDir, timeoutMs });

  const before = await run(['rev-parse', '--short', 'HEAD']);
  const pull = await run(['pull', '--ff-only']);
  if (!pull.ok) {
    const detail = (pull.stderr || pull.stdout || 'git pull failed').trim();
    return {
      ok: false,
      updated: false,
      code: 1,
      lines: [
        `Cannot update JARVIS in ${rootDir}:`,
        ...detail.split(/\r?\n/).map((line) => `  ${line}`),
        'Commit or remove local changes, check your network and git access, then run "jarvis --update" again.',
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
  if (version) lines.push(`Version is now ${version}.`);
  if (currentVersion && version && version !== currentVersion) {
    lines.push(`Restart JARVIS to use version ${version}.`);
  }
  lines.push('If you use a global install (npm install -g), run "npm install -g ." in the folder again.');
  return { ok: true, updated: true, code: 0, lines };
}
