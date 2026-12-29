# JARVIS Linux

JARVIS Linux is a command-line AI agent that works directly on your PC.
It can run shell commands and read, write, and list files with the full permissions of your user account.
It uses a local model through Ollama, or an API model through any OpenAI-compatible endpoint.

## What it does

- Runs shell commands, installs packages, uses git, and manages services.
- Reads, writes, and lists files anywhere your user account can access.
- Runs tools in a loop: the model asks for a tool, JARVIS runs it, and the model reads the result.
- Works in one-shot mode, in an interactive chat, or in a local web UI.

## Requirements

- Linux. It should also run on macOS and Windows.
- Node.js 18 or newer. There are no npm dependencies.
- For local mode: Ollama with a tool-calling model, for example `qwen2.5-coder:7b`.
- For API mode: an API key for an OpenAI-compatible provider.

## Install

```bash
git clone https://github.com/nagendrakattimani18/jarvis-linux.git
cd jarvis-linux
npm install -g .
```

Check the install:

```bash
jarvis --version
```

If you do not want a global install, use `node bin/jarvis.js` instead of `jarvis` in the examples below.

## Check your setup

Run the doctor before you start, or when a model call fails:

```bash
jarvis --doctor
```

It checks:

- Your Node.js version (18 or newer is needed).
- Your API settings: provider, base URL, model, and API key when API mode is used.
- The model endpoint: it calls `GET <base-url>/models`.
- Whether the configured model is in the endpoint model list.

It prints `[PASS]`, `[FAIL]`, or `[SKIP]` for each check. Each failure has a `Fix:` line.
The command exits with code 0 when all checks pass and 1 when a check fails.
It does not print your API key.

## Use a local model (Ollama)

1. Install Ollama from <https://ollama.com/download> and make sure it is running. If it is not running, start it with `ollama serve`.
2. Pull a model that supports tool calling:

   ```bash
   ollama pull qwen2.5-coder:7b
   ```

3. Start JARVIS:

   ```bash
   jarvis
   ```

   Or run one task:

   ```bash
   jarvis "Show disk usage and the 10 largest files in my home folder"
   ```

Local mode is the default. It calls `http://127.0.0.1:11434/v1/chat/completions`.
To use another model, set `JARVIS_LOCAL_MODEL` or pass `--model`.
To use another OpenAI-compatible local server (vLLM, LM Studio, llama.cpp), set `JARVIS_LOCAL_BASE_URL`.

## Use an API model

Set the API key and select `api` mode:

```bash
export JARVIS_PROVIDER=api
export JARVIS_API_KEY=your_api_key_here
export JARVIS_API_MODEL=gpt-4o-mini
jarvis
```

The default endpoint is `https://api.openai.com/v1`.
To use another OpenAI-compatible API, set `JARVIS_API_BASE_URL`:

```bash
export JARVIS_API_BASE_URL=https://openrouter.ai/api/v1
export JARVIS_API_MODEL=your_model_name
```

You can also keep the settings in a `.env` file in the directory where you start JARVIS:

```bash
cp .env.example .env
# Edit .env, then run:
jarvis
```

Never commit your `.env` file. `.gitignore` keeps it out of git.
Real environment variables take priority over values in `.env`.

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `JARVIS_PROVIDER` | `local` | `local` uses the local endpoint. `api` uses the `JARVIS_API_*` settings. |
| `JARVIS_LOCAL_BASE_URL` | `http://127.0.0.1:11434/v1` | Local OpenAI-compatible base URL. |
| `JARVIS_LOCAL_MODEL` | `qwen2.5-coder:7b` | Local model name. |
| `JARVIS_LOCAL_API_KEY` | empty | Optional key for a local server that requires one. |
| `JARVIS_API_BASE_URL` | `https://api.openai.com/v1` | API base URL. |
| `JARVIS_API_KEY` | required in API mode | API key. JARVIS sends it as a Bearer token. |
| `JARVIS_API_MODEL` | `gpt-4o-mini` | API model name. |
| `JARVIS_MAX_STEPS` | `20` | Maximum model and tool rounds for one message. |
| `JARVIS_REQUEST_TIMEOUT_MS` | `300000` | Maximum wait for one model reply. |
| `JARVIS_COMMAND_TIMEOUT_SECONDS` | `120` | Default shell command timeout. A tool call can set `timeout_seconds` from 1 to 600. |
| `JARVIS_MAX_OUTPUT_CHARS` | `30000` | Maximum stdout size and maximum stderr size kept from a command. |
| `JARVIS_MAX_FILE_CHARS` | `200000` | Maximum characters returned by `read_file`. |

Command-line options:

```text
jarvis [options] [prompt...]

  --provider <local|api>  Model backend
  --model <name>          Model name
  --cwd <path>            Working directory for the agent
  --max-steps <number>    Maximum model and tool rounds per message
  --doctor                Check Node, model endpoint, active model, and API settings
  --ui                    Start the local web UI and open it in your browser
  --port <number>         Port for the web UI (default: 4317)
  -h, --help              Show help
  -v, --version           Show the version
```

## Web UI

Start a local web page for JARVIS:

```bash
jarvis --ui
```

It prints an address such as `http://127.0.0.1:4317/`. Open it in your browser.

- The page uses the same agent, tools, config, and working directory as the terminal chat.
- Each tool call shows its name, arguments, result, and run time.
- The right panel shows the model, the setup check results, and session stats.
- `New chat` clears the conversation history and the session stats.

The server listens on `127.0.0.1` only. Other computers on your network cannot reach it.
Press `Ctrl+C` in the terminal to stop it.

Use `--port` to pick another port:

```bash
jarvis --ui --port 8080
```

Do not expose this port to the public internet. The page can run shell commands with your user permissions.

## Chat commands

Inside the interactive chat:

- `/help` shows the commands and examples.
- `/status` shows the provider, model, endpoint, and working directory.
- `/clear` clears the conversation history.
- `/exit` quits.

## Tools

| Tool | What it does |
| --- | --- |
| `shell` | Runs a shell command with your user permissions. Returns exit code, stdout, and stderr. Optional `cwd` and `timeout_seconds` arguments. |
| `read_file` | Reads a text file, optionally from `start_line` to `end_line`. |
| `write_file` | Creates or overwrites a file and creates parent directories if needed. |
| `list_dir` | Lists files and folders in a directory. |

All tools run without a confirmation prompt. This is a full-access agent.

## Full access and safety

- JARVIS runs with your user permissions. It is not a sandbox.
- Shell commands cannot read from the terminal input. Use non-interactive flags such as `-y`, `--yes`, and `-n`. A command that asks for a password, such as `sudo`, can fail or time out.
- The model can make mistakes. Check important changes before you rely on them.
- In API mode, your messages and tool results go to the API provider. In local mode, they stay on your PC unless a command you run uses the network.
- Keep API keys in `.env` or environment variables only.

## Test

```bash
npm test
```

The tests use a fake model, a temp directory, and real local file and shell tools. They do not need Ollama or an API key. The web UI tests start the local server on a free port and call it with HTTP requests.

## How it works

1. Your message goes to the model with the tool list.
2. If the model asks for a tool, JARVIS runs it on your PC.
3. The tool result goes back to the model.
4. Steps 2 and 3 repeat until the model gives a final answer or `JARVIS_MAX_STEPS` is reached.

## License

MIT
