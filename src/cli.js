import path from 'node:path';
import process from 'node:process';
import readline from 'node:readline/promises';
import { VERSION, loadConfig, loadDotEnv } from './config.js';
import { createHistory, runAgentTurn } from './agent.js';
import { formatDoctorReport, runDoctor } from './doctor.js';
import { loadSubagents } from './subagents.js';
import { startUiServer } from './ui.js';
import { updateJarvis } from './update.js';

export const HELP_TEXT = `JARVIS Linux agent - full-access AI agent for your PC

Usage:
  jarvis [options] [prompt...]

Options:
  --provider <local|api>  Model backend (default: JARVIS_PROVIDER or local)
  --model <name>          Model name (default: JARVIS_LOCAL_MODEL or JARVIS_API_MODEL)
  --cwd <path>            Working directory for the agent (default: current directory)
  --max-steps <number>    Max model and tool rounds per message (default: 20)
  --doctor                Check Node, model endpoint, configured model, and API settings
  --update                Pull the latest JARVIS updates from GitHub
  --ui                    Start the local web UI and open it in your browser
  --port <number>         Port for the web UI (default: 4317)
  -h, --help              Show this help
  -v, --version           Show the version

With no prompt, JARVIS starts an interactive chat.
Settings come from environment variables and a .env file in the current directory.
See README.md and .env.example for all settings and examples.
`;

const REPL_HELP = `Commands:
  /help      Show this help
  /status    Show provider, model, endpoint, and working directory
  /agents    List saved sub-agents
  /clear     Clear conversation history
  /exit      Quit

Examples:
  Check disk space and show the 10 largest files in my home folder
  Install ripgrep and search this project for TODO
  Create a Python script that lists large files and run it
`;

const VALUE_OPTIONS = {
  '--provider': 'provider',
  '--model': 'model',
  '--cwd': 'cwd',
  '--max-steps': 'maxSteps',
  '--port': 'port',
};

function setOption(options, name, value) {
  const key = VALUE_OPTIONS[name];
  if (key === 'port') {
    const number = Number(value);
    if (!/^\d+$/.test(value) || !Number.isInteger(number) || number < 0 || number > 65535) {
      throw new Error(`Option ${name} needs a whole number from 0 to 65535.`);
    }
    options.port = number;
  } else {
    options[key] = value;
  }
}

export function parseArgs(argv) {
  const options = {
    help: false,
    version: false,
    provider: null,
    model: null,
    cwd: null,
    maxSteps: null,
    port: null,
    doctor: false,
    update: false,
    ui: false,
    prompt: [],
  };

  const args = [...argv];
  while (args.length > 0) {
    const arg = args.shift();
    if (arg === '-h' || arg === '--help') {
      options.help = true;
    } else if (arg === '-v' || arg === '--version') {
      options.version = true;
    } else if (arg === '--doctor') {
      options.doctor = true;
    } else if (arg === '--update') {
      options.update = true;
    } else if (arg === '--ui') {
      options.ui = true;
    } else if (arg === '--') {
      options.prompt.push(...args);
      break;
    } else if (VALUE_OPTIONS[arg]) {
      const value = args.shift();
      if (value === undefined || value === '') throw new Error(`Option ${arg} needs a value.`);
      setOption(options, arg, value);
    } else if (arg.startsWith('--') && arg.includes('=')) {
      const index = arg.indexOf('=');
      const name = arg.slice(0, index);
      const value = arg.slice(index + 1);
      if (!VALUE_OPTIONS[name]) throw new Error(`Unknown option: ${name}`);
      if (value === '') throw new Error(`Option ${name} needs a value.`);
      setOption(options, name, value);
    } else if (arg.startsWith('-') && arg.length > 1) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      options.prompt.push(arg);
    }
  }
  return options;
}

function describeConfig(config) {
  const backend =
    config.provider === 'local'
      ? 'local (Ollama / OpenAI-compatible server)'
      : 'api (OpenAI-compatible API)';
  return [
    `JARVIS Linux agent ${VERSION}`,
    `Provider: ${backend}`,
    `Model:    ${config.model}`,
    `Endpoint: ${config.baseUrl}`,
    'Access:   FULL (shell and files, same permissions as your user)',
    `Working:  ${config.cwd}`,
  ].join('\n');
}

function shortText(text, max = 240) {
  const value = String(text ?? '');
  return value.length > max ? `${value.slice(0, max - 3)}...` : value;
}

function describeToolCall(call) {
  return `[tool] ${call.name} ${shortText(JSON.stringify(call.arguments))}`;
}

function describeToolResult(call, result) {
  if (result?.error) return `[error] ${call.name}: ${shortText(result.error, 300)}`;
  if (call.name === 'shell') {
    const status = result.timed_out ? 'timed out' : `exit ${result.exit_code}`;
    return `[done] shell ${status}`;
  }
  if (call.name === 'write_file') return `[done] wrote ${result.bytes} bytes to ${result.path}`;
  if (call.name === 'read_file') return `[done] read ${result.returned_lines} lines from ${result.path}`;
  if (call.name === 'list_dir') return `[done] listed ${result.total} entries in ${result.path}`;
  return `[done] ${call.name}`;
}

export async function main(argv = process.argv.slice(2), io = {}) {
  const input = io.input ?? process.stdin;
  const output = io.output ?? process.stdout;
  const errorOutput = io.errorOutput ?? process.stderr;
  const env = io.env ?? process.env;
  const cwd = io.cwd ?? process.cwd();
  const fetchImpl = io.fetchImpl;

  const log = (line = '') => output.write(`${line}\n`);
  const warn = (line = '') => errorOutput.write(`${line}\n`);

  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    warn(`Error: ${error.message}`);
    warn('Run "jarvis --help" for usage.');
    return 1;
  }

  if (options.help) {
    output.write(HELP_TEXT);
    return 0;
  }
  if (options.version) {
    log(VERSION);
    return 0;
  }

  if (options.update && options.prompt.length > 0) {
    warn('Error: --update cannot be used with a prompt.');
    return 1;
  }
  if (options.update) {
    let result;
    try {
      result = await (io.updateJarvis || updateJarvis)({
        rootDir: io.packageRoot,
        currentVersion: VERSION,
        git: io.runGit,
        npm: io.runNpm,
      });
    } catch (error) {
      warn(`Error: ${error.message}`);
      return 1;
    }
    for (const line of result.lines) {
      if (result.ok) log(line);
      else warn(line);
    }
    return result.code;
  }

  if (options.ui && options.prompt.length > 0) {
    warn('Error: --ui cannot be used with a prompt.');
    return 1;
  }

  if (io.loadEnv !== false) loadDotEnv(path.join(cwd, '.env'), env);

  const workDir = options.cwd ? path.resolve(cwd, options.cwd) : cwd;

  if (options.doctor) {
    const report = await runDoctor({
      env,
      cwd: workDir,
      provider: options.provider,
      model: options.model,
      fetchImpl,
      nodeVersion: io.nodeVersion,
    });
    log(formatDoctorReport(report));
    return report.ok ? 0 : 1;
  }

  let config;
  try {
    config = loadConfig({
      env,
      cwd: workDir,
      provider: options.provider,
      model: options.model,
      maxSteps: options.maxSteps,
    });
  } catch (error) {
    warn(`Error: ${error.message}`);
    return 1;
  }

  if (options.ui) {
    let ui;
    try {
      ui = await startUiServer({ config, env, fetchImpl, port: options.port });
    } catch (error) {
      warn(`Error: ${error.message}`);
      return 1;
    }
    log(`JARVIS web UI: ${ui.url}`);
    log('Open this address in your browser. Press Ctrl+C to stop.');
    await new Promise((resolve) => {
      const stop = () => {
        ui.close().then(resolve, resolve);
      };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    });
    return 0;
  }

  const state = { history: createHistory(config) };

  const ask = async (text) => {
    const result = await runAgentTurn(state.history, text, {
      config,
      fetchImpl,
      onToolCall: (call) => warn(describeToolCall(call)),
      onToolResult: (call, result) => warn(describeToolResult(call, result)),
    });
    if (result.content) log(result.content);
    else log('(The model returned an empty reply.)');
  };

  if (options.prompt.length > 0) {
    try {
      await ask(options.prompt.join(' '));
      return 0;
    } catch (error) {
      warn(`Error: ${error.message}`);
      return 1;
    }
  }

  log(describeConfig(config));
  log('Type /help for commands. Press Ctrl+C or Ctrl+D to exit.');

  const rl = readline.createInterface({ input, output });
  rl.on('SIGINT', () => rl.close());

  try {
    while (true) {
      let line;
      try {
        line = await rl.question('\njarvis> ');
      } catch {
        break;
      }

      const text = line.trim();
      if (!text) continue;
      if (text === '/exit' || text === '/quit') break;
      if (text === '/help') {
        log(REPL_HELP);
        continue;
      }
      if (text === '/status') {
        log(describeConfig(config));
        continue;
      }
      if (text === '/agents') {
        try {
          const agents = await loadSubagents(config);
          if (agents.length === 0) {
            log('No sub-agents yet. Ask JARVIS to create one, for example: "Create a sub-agent named researcher that finds facts in files and reports sources."');
          } else {
            for (const agent of agents) {
              const model = agent.model ? `, model ${agent.model}` : '';
              log(`${agent.name} (${agent.tools.join(', ')}${model}) - ${agent.description}`);
            }
          }
        } catch (error) {
          warn(`Error: ${error.message}`);
        }
        continue;
      }
      if (text === '/clear') {
        state.history = createHistory(config);
        log('Conversation cleared.');
        continue;
      }
      if (text.startsWith('/')) {
        warn(`Unknown command: ${text}. Type /help.`);
        continue;
      }

      try {
        await ask(text);
      } catch (error) {
        warn(`Error: ${error.message}`);
      }
    }
  } finally {
    rl.close();
  }

  return 0;
}
