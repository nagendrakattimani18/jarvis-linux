import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const MAX_READ_BYTES = 5_000_000;
const MAX_EDIT_BYTES = 5_000_000;
const MAX_LIST_ENTRIES = 500;

export const toolDefinitions = [
  {
    type: 'function',
    function: {
      name: 'shell',
      description:
        'Run a shell command on the user PC with full user permissions. stdin is closed, so use non-interactive flags. Returns exit code, stdout, and stderr.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'The shell command to run.' },
          cwd: {
            type: 'string',
            description: 'Directory for the command. Defaults to the agent working directory.',
          },
          timeout_seconds: {
            type: 'integer',
            minimum: 1,
            maximum: 600,
            description: 'Maximum run time in seconds. Defaults to 120.',
          },
        },
        required: ['command'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a text file from the user PC. Supports an optional line range.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path. Relative paths use the working directory.' },
          start_line: { type: 'integer', minimum: 1, description: 'First line to read (1-based).' },
          end_line: { type: 'integer', minimum: 1, description: 'Last line to read (inclusive).' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Create or overwrite a file on the user PC. Parent directories are created automatically.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path. Relative paths use the working directory.' },
          content: { type: 'string', description: 'Full new text content of the file.' },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description:
        'Change part of an existing text file by exact text match. Replaces old_text with new_text. Read the file first and copy old_text exactly, including spaces and line breaks. Fails if old_text is missing or matches more than one place, unless replace_all is true. Use write_file to create a new file or replace the whole file.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path. Relative paths use the working directory.' },
          old_text: {
            type: 'string',
            description: 'Exact existing text to replace, including spaces and line breaks.',
          },
          new_text: { type: 'string', description: 'Text to put in place of old_text. Can be empty to delete the old text.' },
          replace_all: {
            type: 'boolean',
            description: 'Replace every match. Defaults to false, which needs exactly one match.',
          },
        },
        required: ['path', 'old_text', 'new_text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_dir',
      description: 'List files and folders in a directory on the user PC.',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Directory path. Defaults to the agent working directory.',
          },
        },
      },
    },
  },
];

export function resolveUserPath(input, config) {
  if (typeof input !== 'string' || input.trim() === '') {
    throw new Error('path is required');
  }
  const value = input.trim();
  const home = config.homeDir || os.homedir();
  if (value === '~') return home;
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return path.resolve(home, value.slice(2));
  }
  return path.resolve(config.cwd, value);
}

function positiveInt(value, fallback) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : fallback;
}

function shellTool(args, config) {
  return new Promise((resolve) => {
    const cwd = args.cwd ? resolveUserPath(args.cwd, config) : config.cwd;
    const timeoutSeconds = Math.min(
      Math.max(positiveInt(args.timeout_seconds, config.commandTimeoutSeconds), 1),
      600,
    );
    const limit = config.maxOutputChars;

    let child;
    try {
      child = spawn(args.command, {
        cwd,
        shell: true,
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      });
    } catch (error) {
      resolve({ error: error.message });
      return;
    }

    let stdout = '';
    let stderr = '';
    let truncated = false;
    let timedOut = false;
    let spawnError = null;
    let settled = false;

    const append = (current, chunk) => {
      if (current.length >= limit) {
        truncated = true;
        return current;
      }
      let text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      if (current.length + text.length > limit) {
        text = text.slice(0, limit - current.length);
        truncated = true;
      }
      return current + text;
    };

    child.stdout.on('data', (chunk) => {
      stdout = append(stdout, chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr = append(stderr, chunk);
    });

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (process.platform !== 'win32' && child.pid) {
          process.kill(-child.pid, 'SIGKILL');
        } else {
          child.kill('SIGKILL');
        }
      } catch {
        try {
          child.kill('SIGKILL');
        } catch {
          // The process already ended.
        }
      }
    }, timeoutSeconds * 1000);

    child.on('error', (error) => {
      spawnError = error;
    });

    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      if (spawnError && code === null && !timedOut) {
        resolve({ error: spawnError.message });
        return;
      }
      resolve({
        ok: !timedOut && code === 0,
        exit_code: code,
        signal: signal || null,
        timed_out: timedOut,
        truncated,
        stdout,
        stderr,
      });
    });
  });
}

async function readFileTool(args, config) {
  const target = resolveUserPath(args.path, config);
  const stat = await fs.stat(target);
  if (!stat.isFile()) return { error: `Not a file: ${target}` };
  if (stat.size > MAX_READ_BYTES) {
    return {
      error: `File is ${stat.size} bytes, above the ${MAX_READ_BYTES} byte read limit. Use shell with head, tail, sed, or grep to read parts of it.`,
    };
  }

  const buffer = await fs.readFile(target);
  if (buffer.includes(0)) {
    return { error: `File appears to be binary: ${target}. Use shell for binary files.` };
  }

  const raw = buffer.toString('utf8');
  const lines = raw === '' ? [] : raw.split(/\r?\n/);
  const start = positiveInt(args.start_line, 1);
  const end = positiveInt(args.end_line, lines.length);
  if (end < start) return { error: 'end_line must be greater than or equal to start_line' };

  const selected = lines.slice(start - 1, end);
  let content = selected.join('\n');
  let truncated = false;
  if (content.length > config.maxFileChars) {
    content = content.slice(0, config.maxFileChars);
    truncated = true;
  }

  return {
    ok: true,
    path: target,
    start_line: start,
    end_line: Math.min(end, lines.length),
    total_lines: lines.length,
    returned_lines: selected.length,
    truncated,
    content,
  };
}

async function writeFileTool(args, config) {
  if (typeof args.content !== 'string') return { error: 'content must be a string' };
  const target = resolveUserPath(args.path, config);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, args.content, 'utf8');
  const stat = await fs.stat(target);
  return { ok: true, path: target, bytes: stat.size };
}

async function editFileTool(args, config) {
  if (typeof args.old_text !== 'string' || args.old_text === '') {
    return { error: 'old_text is required and must not be empty.' };
  }
  if (typeof args.new_text !== 'string') return { error: 'new_text must be a string.' };
  if (args.old_text === args.new_text) {
    return { error: 'old_text and new_text are the same. Nothing to change.' };
  }

  const target = resolveUserPath(args.path, config);
  const stat = await fs.stat(target);
  if (!stat.isFile()) return { error: `Not a file: ${target}` };
  if (stat.size > MAX_EDIT_BYTES) {
    return {
      error: `File is ${stat.size} bytes, above the ${MAX_EDIT_BYTES} byte edit limit. Use shell for very large files.`,
    };
  }

  const buffer = await fs.readFile(target);
  if (buffer.includes(0)) {
    return { error: `File appears to be binary: ${target}. Use shell for binary files.` };
  }

  const raw = buffer.toString('utf8');
  const needle = args.old_text;
  const first = raw.indexOf(needle);
  if (first === -1) {
    return {
      error: `old_text was not found in ${target}. Read the file and copy the exact text, including spaces and line breaks.`,
    };
  }

  let matches = 0;
  for (let index = first; index !== -1; index = raw.indexOf(needle, index + needle.length)) {
    matches += 1;
  }
  const replaceAll = args.replace_all === true;
  if (matches > 1 && !replaceAll) {
    return {
      error: `old_text matches ${matches} places in ${target}. Add more text around it to make a unique match, or set replace_all to true.`,
    };
  }

  const firstLine = raw.slice(0, first).split('\n').length;
  const next = replaceAll
    ? raw.split(needle).join(args.new_text)
    : raw.slice(0, first) + args.new_text + raw.slice(first + needle.length);
  await fs.writeFile(target, next, 'utf8');
  const written = await fs.stat(target);
  return {
    ok: true,
    path: target,
    replacements: replaceAll ? matches : 1,
    first_line: firstLine,
    bytes: written.size,
  };
}

async function listDirTool(args, config) {
  const target = args.path ? resolveUserPath(args.path, config) : config.cwd;
  const entries = await fs.readdir(target, { withFileTypes: true });
  const items = await Promise.all(
    entries.map(async (entry) => {
      let type = 'other';
      if (entry.isDirectory()) type = 'dir';
      else if (entry.isSymbolicLink()) type = 'symlink';
      else if (entry.isFile()) type = 'file';

      let size = null;
      try {
        const stat = await fs.lstat(path.join(target, entry.name));
        size = stat.size;
      } catch {
        // The entry may have changed while listing.
      }
      return { name: entry.name, type, size };
    }),
  );

  items.sort((a, b) => {
    if (a.type === 'dir' && b.type !== 'dir') return -1;
    if (a.type !== 'dir' && b.type === 'dir') return 1;
    return a.name.localeCompare(b.name);
  });

  return {
    ok: true,
    path: target,
    total: items.length,
    truncated: items.length > MAX_LIST_ENTRIES,
    entries: items.slice(0, MAX_LIST_ENTRIES),
  };
}

const handlers = {
  shell: shellTool,
  read_file: readFileTool,
  write_file: writeFileTool,
  edit_file: editFileTool,
  list_dir: listDirTool,
};

export async function executeTool(name, args, config) {
  const handler = handlers[name];
  if (!handler) {
    return {
      error: `Unknown tool "${name}". Available tools: ${Object.keys(handlers).join(', ')}`,
    };
  }
  const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  try {
    return await handler(safeArgs, config);
  } catch (error) {
    return { error: error?.message || String(error) };
  }
}
