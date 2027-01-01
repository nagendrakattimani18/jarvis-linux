# JARVIS Linux

JARVIS Linux is a command-line AI agent that works directly on your PC.
It can run shell commands and read, write, and list files with the full permissions of your user account.
It uses a local model through Ollama, or an API model through any OpenAI-compatible endpoint.

## What it does

- Runs shell commands, installs packages, uses git, and manages services.
- Reads, writes, edits, and lists files anywhere your user account can access.
- Runs tools in a loop: the model asks for a tool, JARVIS runs it, and the model reads the result.
- Works in one-shot mode, in an interactive chat, or in a local web UI.
- Creates, updates, saves, and runs sub-agents with their own instructions, tools, and optional model.
- Pulls new updates from GitHub with `jarvis --update`, from a git clone or a global npm install.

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

## Update JARVIS

If you installed JARVIS from a git clone, pull the latest commits from GitHub:

```bash
jarvis --update
```

JARVIS runs `git pull --ff-only` in its own folder. It shows the new commit and version when it updates, or says that it is already up to date.
A fast-forward pull fails if you have local commits or changes that conflict. Commit or remove those changes, then run `jarvis --update` again.
If you use a global install, `jarvis --update` runs `npm install -g` with the GitHub address to install the latest version.
After an update, restart JARVIS to use the new version.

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
| `JARVIS_CONFIG_FILE` | `~/.jarvis/config.json` | File that stores the provider and model saved in the web UI. A relative path uses the working directory. |
| `JARVIS_SUBAGENTS_FILE` | `~/.jarvis/subagents.json` | File that stores saved sub-agents. A relative path uses the working directory. |

Command-line options:

```text
jarvis [options] [prompt...]

  --provider <local|api>  Model backend
  --model <name>          Model name
  --cwd <path>            Working directory for the agent
  --max-steps <number>    Maximum model and tool rounds per message
  --doctor                Check Node, model endpoint, active model, and API settings
  --update                Pull the latest JARVIS updates from GitHub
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
- The sidebar menu has five views: `Dashboard` shows the engine, session stats, and setup check. `Agents` shows the saved sub-agents. `Workspace` is the chat. `Marketplace` lists the built-in tools. `Settings` lets you change the provider and model.
- Use the `Settings` view to add or switch a provider. Choose a preset (`Ollama`, Groq, OneAIKey, Aion Labs, Gonka, OpenRouter, Gemini, OpenAI, OpenCode Zen, LM Studio, AI Gateway, Cohere, or Venice), then set the model, base URL, API key, working folder, and runtime limits. Use `Test connection` or `Fetch models` to check the current endpoint. The `Add Provider (Manual)` card lets you connect to another OpenAI-compatible endpoint, choose one of its discovered models, and save it as a selectable provider. Saved custom providers can be selected or deleted. Press `Save settings` to keep the active configuration locally. Environment variables remain higher priority than saved values.
- The config file is `~/.jarvis/config.json` by default. Set `JARVIS_CONFIG_FILE` to use another file. The file keeps one model for each provider:

  ```json
  {
    "version": 1,
    "provider": "local",
    "models": { "local": "qwen2.5-coder:7b", "api": "gpt-4o-mini" }
  }
  ```

  Command-line options and real environment variables take priority over saved values. For example, if `JARVIS_PROVIDER` or `JARVIS_LOCAL_MODEL` is set, it overrides the config file. Remove that variable to use the saved value. Provider endpoints and API keys can be saved through Settings; environment variables still override saved values. Config files are written with owner-only permissions. You can also keep credentials in `.env` or environment variables.
- Use the `Agents` view to create, edit, or delete a sub-agent. It lists each saved sub-agent with its tools and model. Press the pencil button to load a sub-agent into the form and change its description, instructions, tools, or model.
- `New chat` clears the conversation history and the session stats. Saved sub-agents are kept.

The server listens on `127.0.0.1` only. Other computers on your network cannot reach it.
Press `Ctrl+C` in the terminal to stop it.

Use `--port` to pick another port:

```bash
jarvis --ui --port 8080
```

Do not expose this port to the public internet. The page can run shell commands with your user permissions.

## Sub-agents

A sub-agent is a saved helper with its own name, description, instructions, and tool list. It can also use a different model.
JARVIS can create, update, and run sub-agents for focused tasks, and the web UI has a `SUB-AGENTS` card for the same job.

Ask JARVIS to create one in the terminal or in the web UI:

```text
Create a sub-agent named researcher that reads files, finds facts, and reports them with file names and line numbers.
```

Or create one in the web UI `SUB-AGENTS` card. Fill in the name, description, and instructions. Pick the tools and, if you want, a model.

To change a saved sub-agent in the web UI, press the pencil button next to its name. The form loads its current values. Change the description, instructions, tools, or model, then press `Save changes`. The name stays the same.

Saved sub-agents are kept in `~/.jarvis/subagents.json` across sessions. Set `JARVIS_SUBAGENTS_FILE` to use another file.

How sub-agents work:

- `run_subagent` starts the sub-agent in a fresh conversation. It does not see the main chat history.
- The sub-agent gets only the tools selected for it, from `shell`, `read_file`, `write_file`, `edit_file`, and `list_dir`.
- A sub-agent cannot create or run other sub-agents. This prevents loops.
- A sub-agent uses the main model unless you set a model for it.
- The main agent gets the sub-agent's final reply, the number of steps, and the names of the tools it used.
- Sub-agent tool calls run with your user permissions, like all other tools.

You can update, list, run, and delete sub-agents with the sub-agent tools. The main agent uses them when you ask. For example: "Change the researcher sub-agent to use only read_file and the model gpt-4o-mini." In the terminal chat, `/agents` lists the saved sub-agents.

## Chat commands

Inside the interactive chat:

- `/help` shows the commands and examples.
- `/status` shows the provider, model, endpoint, and working directory.
- `/agents` lists the saved sub-agents.
- `/clear` clears the conversation history.
- `/exit` quits.

## Tools

| Tool | What it does |
| --- | --- |
| `shell` | Runs a shell command with your user permissions. Returns exit code, stdout, and stderr. Optional `cwd` and `timeout_seconds` arguments. |
| `read_file` | Reads a text file, optionally from `start_line` to `end_line`. |
| `write_file` | Creates or overwrites a file and creates parent directories if needed. |
| `edit_file` | Changes part of an existing text file. Replaces exact `old_text` with `new_text`. Fails if `old_text` is missing or matches more than one place. Set `replace_all` to true to replace every match. Read the file first and copy `old_text` exactly, including spaces and line breaks. Use `write_file` for a new file or a full rewrite. |
| `list_dir` | Lists files and folders in a directory. |
| `create_subagent` | Saves a new sub-agent with a name, description, instructions, optional tool list, and optional model. |
| `update_subagent` | Changes the description, instructions, tools, or model of a saved sub-agent. Only the fields you give change. |
| `list_subagents` | Lists the saved sub-agents. |
| `delete_subagent` | Deletes a saved sub-agent by name. |
| `run_subagent` | Runs a saved sub-agent on one task in a fresh conversation and returns its final reply. |

All tools run without a confirmation prompt. This is a full-access agent.

## Full access and safety

- JARVIS runs with your user permissions. It is not a sandbox.
- Shell commands cannot read from the terminal input. Use non-interactive flags such as `-y`, `--yes`, and `-n`. A command that asks for a password, such as `sudo`, can fail or time out.
- The model can make mistakes. Check important changes before you rely on them.
- In API mode, your messages and tool results go to the API provider. In local mode, they stay on your PC unless a command you run uses the network.
- Saved API keys are stored in the local config file with owner-only permissions; use `.env` or environment variables instead if you prefer not to persist credentials there.

## Test

```bash
npm test
```

The tests use a fake model, a temp directory, and real local file and shell tools. The file tool tests cover `edit_file`: a unique match, a missing match, a match that needs `replace_all`, and a binary file. They do not need Ollama or an API key. The sub-agent tests use a temp sub-agent file and check the saved file, the tool limits, and the parent and sub-agent model calls. The web UI tests start the local server on a free port and call it with HTTP requests. They also save settings through `POST /api/settings`, check the config file, check the new provider and model on the next chat call, and check that bad input does not change the file. The update tests use a temporary git repository with a real local remote, a fake git command, and a fake npm command for installs without a `.git` folder.

## How it works

1. Your message goes to the model with the tool list.
2. If the model asks for a tool, JARVIS runs it on your PC.
3. The tool result goes back to the model.
4. Steps 2 and 3 repeat until the model gives a final answer or `JARVIS_MAX_STEPS` is reached.
5. When the model calls `run_subagent`, JARVIS runs a second agent loop for the sub-agent with its own instructions and tools, then returns the sub-agent's final reply as the tool result.

## License

MIT
