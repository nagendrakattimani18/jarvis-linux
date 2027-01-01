(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const stream = $('stream');
  const input = $('input');
  const sendBtn = $('send');
  const state = {
    busy: false,
    agents: [],
    editing: null,
    view: 'dashboard',
    models: { local: 'qwen2.5-coder:7b', api: 'gpt-4o-mini' },
    customProviders: [],
    discoveredProviderModels: [],
    logIndex: 0,
    activityCursor: 0,
    toolCards: new Map(),
    pollingActivity: false,
    activityPollWarning: false,
  };

  const TOOL_LABELS = {
    shell: 'Shell commands',
    read_file: 'Read files',
    write_file: 'Write files',
    edit_file: 'Edit files',
    list_dir: 'List folders',
    create_subagent: 'Create sub-agents',
    list_subagents: 'List sub-agents',
    update_subagent: 'Update sub-agents',
    delete_subagent: 'Delete sub-agents',
    run_subagent: 'Run sub-agents',
  };

  const TOOL_DESCRIPTIONS = {
    shell: 'Run shell commands with your user permissions.',
    read_file: 'Read a text file, in full or by line range.',
    write_file: 'Create a new file or replace a whole file.',
    edit_file: 'Change an existing file by an exact old-text and new-text match.',
    list_dir: 'List the files and folders in a directory.',
    create_subagent: 'Save a new sub-agent with its own instructions and tools.',
    list_subagents: 'List the saved sub-agents.',
    update_subagent: 'Change the instructions, tools, or model of a saved sub-agent.',
    delete_subagent: 'Delete a saved sub-agent.',
    run_subagent: 'Run a saved sub-agent on a task in a fresh conversation.',
  };

  const TOOL_ACTIVITY = {
    shell: 'Running shell command',
    read_file: 'Reading file',
    write_file: 'Writing file',
    edit_file: 'Editing file',
    list_dir: 'Inspecting directory',
    create_subagent: 'Creating sub-agent',
    list_subagents: 'Checking saved sub-agents',
    update_subagent: 'Updating sub-agent',
    delete_subagent: 'Deleting sub-agent',
    run_subagent: 'Running sub-agent',
  };

  const INTRO_HTML = 'Ask JARVIS to do real work on this PC. It can run shell commands and read, write, and list files with your user permissions. <b>Every tool call shows the arguments and the result below.</b>';

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function scrollStream() {
    stream.scrollTop = stream.scrollHeight;
  }

  function logMeta(role, label) {
    const meta = el('div', 'log-meta');
    const index = ++state.logIndex;
    meta.appendChild(el('span', 'log-role', role));
    meta.appendChild(el('span', 'log-label', label));
    meta.appendChild(el('span', 'log-index mono', '#' + String(index).padStart(3, '0')));
    meta.appendChild(el('time', 'log-time mono', new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })));
    return meta;
  }

  function addIntro() {
    const row = el('div', 'msg ai intro');
    const main = el('div', 'msg-main');
    main.appendChild(logMeta('SYSTEM', 'SESSION READY'));
    const bubble = el('div', 'bubble');
    bubble.innerHTML = INTRO_HTML;
    main.appendChild(bubble);
    row.appendChild(el('div', 'av', 'J'));
    row.appendChild(main);
    stream.appendChild(row);
  }

  function addMessage(role, text) {
    const row = el('div', 'msg ' + role);
    const main = el('div', 'msg-main');
    const label = role === 'user' ? 'PROMPT SUBMITTED' : 'ASSISTANT RESPONSE';
    main.appendChild(logMeta(role === 'user' ? 'YOU' : 'JARVIS', label));
    main.appendChild(el('div', 'bubble', text));
    row.appendChild(el('div', 'av', role === 'user' ? 'YOU' : 'J'));
    row.appendChild(main);
    stream.appendChild(row);
    scrollStream();
  }

  function addError(text) {
    const row = el('div', 'msg ai');
    const main = el('div', 'msg-main');
    main.appendChild(logMeta('JARVIS', 'REQUEST ERROR'));
    main.appendChild(el('div', 'bubble error', text));
    row.appendChild(el('div', 'av', 'J'));
    row.appendChild(main);
    stream.appendChild(row);
    scrollStream();
  }

  function formatResult(tool) {
    const r = tool.result;
    if (!r) return 'No result.';
    if (r.error) return 'Error: ' + r.error;

    if (tool.name === 'shell') {
      let out = '';
      if (r.stdout) out += String(r.stdout).replace(/\s+$/, '');
      if (r.stderr) out += (out ? '\n' : '') + '[stderr]\n' + String(r.stderr).replace(/\s+$/, '');
      const status = r.timed_out ? 'timed out' : 'exit ' + r.exit_code;
      if (!out.trim()) out = '(' + status + ')';
      if (r.truncated) out += '\n[output truncated]';
      return out;
    }

    if (tool.name === 'read_file') {
      let out = String(r.content || '');
      out += '\n\n[lines ' + r.start_line + '-' + r.end_line + ' of ' + r.total_lines + (r.truncated ? ', truncated' : '') + ']';
      return out;
    }

    if (tool.name === 'write_file') {
      return 'Wrote ' + r.bytes + ' bytes to ' + r.path;
    }

    if (tool.name === 'edit_file') {
      const count = r.replacements === 1 ? '1 place' : r.replacements + ' places';
      return 'Changed ' + count + ' in ' + r.path + ' (line ' + r.first_line + ') · ' + r.bytes + ' bytes';
    }

    if (tool.name === 'list_dir') {
      const lines = (r.entries || []).map((entry) => {
        const kind = entry.type === 'dir' ? 'dir ' : entry.type === 'symlink' ? 'link' : 'file';
        return kind + '  ' + entry.name;
      });
      return lines.join('\n') + '\n\n[' + r.total + ' entries in ' + r.path + (r.truncated ? ', truncated' : '') + ']';
    }

    if (tool.name === 'create_subagent') {
      const agent = r.agent || {};
      return 'Created sub-agent "' + agent.name + '" · tools: ' + (agent.tools || []).join(', ') + (agent.model ? ' · model: ' + agent.model : '');
    }

    if (tool.name === 'list_subagents') {
      if (!r.subagents || r.subagents.length === 0) return 'No saved sub-agents.';
      return r.subagents.map((agent) => agent.name + ' - ' + agent.description + ' [' + agent.tools.join(', ') + ']').join('\n');
    }

    if (tool.name === 'update_subagent') {
      const agent = r.agent || {};
      return 'Updated sub-agent "' + agent.name + '" · tools: ' + (agent.tools || []).join(', ') + (agent.model ? ' · model: ' + agent.model : '');
    }

    if (tool.name === 'delete_subagent') {
      return 'Deleted sub-agent "' + r.deleted + '".';
    }

    if (tool.name === 'run_subagent') {
      const used = r.tools_used && r.tools_used.length ? ' · tools: ' + r.tools_used.join(', ') : '';
      return String(r.reply || '(empty reply)') + '\n\n[agent: ' + r.agent + ' · ' + r.steps + ' steps' + (r.model ? ' · ' + r.model : '') + used + ']';
    }

    return JSON.stringify(r, null, 2);
  }

  function addTool(tool, running = false) {
    const existing = state.toolCards.get(tool.id);
    if (existing) {
      updateTool(existing, tool, running);
      return;
    }

    const card = el('div', 'tool');
    const head = el('div', 'tool-head');
    const title = el('div', 'tool-title');
    head.appendChild(el('span', 'name mono', tool.name));
    title.appendChild(el('span', 'tool-kind', tool.activityLabel || TOOL_ACTIVITY[tool.name] || 'Running tool'));
    title.appendChild(el('time', 'tool-time mono', new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })));
    head.appendChild(title);

    const failed = Boolean(tool.result && tool.result.error);
    const seconds = tool.duration_ms === null || tool.duration_ms === undefined
      ? ''
      : ' · ' + (tool.duration_ms / 1000).toFixed(1) + 's';
    const label = running ? '◌ running' : failed ? '✗ error' : '✓ done';
    const status = el('span', 'ok mono' + (failed ? ' bad' : '') + (running ? ' active' : ''), label + seconds);

    head.appendChild(status);
    card.appendChild(head);
    const sections = el('div', 'tool-sections');
    const args = el('section', 'tool-section');
    args.appendChild(el('div', 'tool-section-label', 'INPUT ARGUMENTS'));
    const argsBody = el('pre', 'tool-body mono', JSON.stringify(tool.arguments || {}, null, 2));
    args.appendChild(argsBody);
    const result = el('section', 'tool-section');
    const resultLabel = el('div', 'tool-section-label', running ? 'LIVE STATUS' : failed ? 'ERROR OUTPUT' : 'EXECUTION OUTPUT');
    const resultBody = el('pre', 'tool-body mono', running ? 'Tool started; waiting for its result…' : formatResult(tool));
    result.append(resultLabel, resultBody);
    sections.append(args, result);
    card.appendChild(sections);
    const cardState = { card, status, resultLabel, resultBody };
    if (tool.id) state.toolCards.set(tool.id, cardState);
    stream.appendChild(card);
    scrollStream();
  }

  function updateTool(cardState, tool, running = false) {
    const failed = Boolean(tool.result && tool.result.error);
    const seconds = tool.duration_ms === null || tool.duration_ms === undefined
      ? ''
      : ' · ' + (tool.duration_ms / 1000).toFixed(1) + 's';
    cardState.status.className = 'ok mono' + (failed ? ' bad' : '') + (running ? ' active' : '');
    cardState.status.textContent = (running ? '◌ running' : failed ? '✗ error' : '✓ done') + seconds;
    cardState.resultLabel.textContent = running ? 'LIVE STATUS' : failed ? 'ERROR OUTPUT' : 'EXECUTION OUTPUT';
    cardState.resultBody.textContent = running ? 'Tool started; waiting for its result…' : formatResult(tool);
    scrollStream();
  }

  function addActivityNote(event, label, detail) {
    const row = el('div', 'activity-note ' + event.type);
    row.appendChild(el('span', 'activity-marker', event.type === 'request_error' ? '!' : '›'));
    const body = el('div', 'activity-note-body');
    body.appendChild(logMeta('ACTIVITY', label));
    body.appendChild(el('div', 'activity-detail', detail));
    row.appendChild(body);
    stream.appendChild(row);
    scrollStream();
  }

  function renderActivity(event) {
    if (event.type === 'request_start') {
      addActivityNote(event, 'TASK RECEIVED', 'Preparing request and inspecting the available actions.');
    } else if (event.type === 'model_request') {
      addActivityNote(event, 'MODEL CHECK', 'Step ' + event.step + ' of ' + event.maxSteps + ' · checking the request and choosing the next action.');
    } else if (event.type === 'tool_start') {
      addTool({
        id: event.id,
        name: event.name,
        arguments: event.arguments,
        activityLabel: TOOL_ACTIVITY[event.name] || 'Running tool',
      }, true);
    } else if (event.type === 'tool_result') {
      const card = state.toolCards.get(event.id);
      if (card) updateTool(card, event);
      else addTool(event);
    } else if (event.type === 'request_error') {
      addActivityNote(event, 'TASK FAILED', event.error);
    }
  }

  async function pollActivity() {
    if (state.pollingActivity) return;
    state.pollingActivity = true;
    try {
      const res = await fetch('/api/activity?after=' + state.activityCursor);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
      for (const event of data.events || []) {
        state.activityCursor = Math.max(state.activityCursor, event.sequence);
        renderActivity(event);
      }
    } catch (error) {
      if (!state.activityPollWarning) {
        state.activityPollWarning = true;
        addActivityNote({ type: 'request_error' }, 'ACTIVITY FEED UNAVAILABLE', error.message);
      }
    } finally {
      state.pollingActivity = false;
    }
  }

  function renderStats(stats) {
    const value = stats || { messages: 0, toolCalls: 0, toolMs: 0, tokens: 0 };
    const grid = $('stats');
    grid.textContent = '';
    const items = [
      [String(value.toolCalls), 'TOOL CALLS'],
      [(value.toolMs / 1000).toFixed(1) + 's', 'TOOL TIME'],
      [String(value.tokens), 'TOKENS'],
      [String(value.messages), 'MESSAGES'],
    ];
    for (const [big, small] of items) {
      const box = el('div', 'stat');
      box.appendChild(el('b', '', big));
      box.appendChild(el('span', '', small));
      grid.appendChild(box);
    }
  }

  function providerName(provider) {
    return provider === 'local' ? 'Local model' : 'API model';
  }

  function renderEngine(data) {
    const engine = $('engine');
    engine.textContent = '';
    const ready = data.doctor && data.doctor.ok;
    engine.appendChild(el('strong', '', providerName(data.config.provider)));
    engine.appendChild(document.createTextNode(data.config.model));
    engine.appendChild(el('br'));
    engine.appendChild(el('span', ready ? 'ready' : 'notready', ready ? '● Ready' : '● Check setup'));
    engine.appendChild(el('br'));
    engine.appendChild(document.createTextNode(data.config.baseUrl));

    $('modelChip').textContent = data.config.model;
    $('toolsChip').textContent = data.tools.length + ' tools';
    $('topProvider').textContent = (data.config.provider === 'local' ? 'Local' : 'API') + ' · ' + data.config.baseUrl;
    $('topDot').className = ready ? 'green-dot' : 'amber-dot';
    $('footDot').className = ready ? 'green-dot' : 'amber-dot';
    $('footText').textContent = ready ? 'Ready · v' + data.version : 'Check setup · v' + data.version;
  }

  function checkIcon(status) {
    if (status === 'pass') return { cls: 'ic ok', text: '✓' };
    if (status === 'fail') return { cls: 'ic warn', text: '✗' };
    return { cls: 'ic skip', text: '–' };
  }

  function renderDoctor(doctor) {
    const box = $('doctor');
    box.textContent = '';
    if (!doctor || !Array.isArray(doctor.checks)) {
      box.appendChild(el('p', 'muted', 'No setup check result.'));
      return;
    }
    for (const check of doctor.checks) {
      const icon = checkIcon(check.status);
      const row = el('div', 'row');
      row.appendChild(el('span', icon.cls, icon.text));
      row.appendChild(el('span', '', check.name));
      box.appendChild(row);
      if (check.status !== 'pass' && check.detail) {
        box.appendChild(el('div', 'check-detail', check.detail));
      }
      if (check.status === 'fail') {
        for (const fix of check.fix || []) {
          box.appendChild(el('div', 'check-fix', 'Fix: ' + fix));
        }
      }
    }
  }

  function renderTools(tools) {
    const box = $('toolsList');
    box.textContent = '';
    for (const name of tools) {
      const item = el('div', 'market-tool');
      const top = el('div', 'tool-top');
      top.appendChild(el('span', 'tool-name mono', name));
      top.appendChild(el('span', 'tool-label', TOOL_LABELS[name] || name));
      item.appendChild(top);
      item.appendChild(el('div', 'tool-desc', TOOL_DESCRIPTIONS[name] || 'Built-in JARVIS tool.'));
      box.appendChild(item);
    }
  }

  function renderSettings(data) {
    const cfg = data.config || {};
    const models = cfg.models || {};
    state.models = {
      local: models.local || (cfg.provider === 'local' ? cfg.model : 'qwen2.5-coder:7b'),
      api: models.api || (cfg.provider === 'api' ? cfg.model : 'gpt-4o-mini'),
    };
    $('settingProvider').value = cfg.provider === 'api' ? 'api' : 'local';
    $('settingModel').value = cfg.model || '';
    $('settingBaseUrl').value = cfg.baseUrl || (cfg.provider === 'api'
      ? 'https://api.openai.com/v1'
      : 'http://127.0.0.1:11434/v1');
    $('settingCwd').value = cfg.cwd || '';
    $('settingApiKey').value = '';
    $('settingApiKey').placeholder = cfg.apiKeyConfigured
      ? 'Saved key configured'
      : (cfg.provider === 'api' ? 'API key required' : 'Optional API key');
    $('settingMaxSteps').value = String(cfg.maxSteps ?? 20);
    $('settingRequestTimeout').value = String(cfg.requestTimeoutMs ?? 300000);
    $('settingCommandTimeout').value = String(cfg.commandTimeoutSeconds ?? 120);
    $('settingMaxOutput').value = String(cfg.maxOutputChars ?? 30000);
    $('settingMaxFile').value = String(cfg.maxFileChars ?? 200000);
    state.customProviders = Array.isArray(cfg.customProviders) ? cfg.customProviders : [];
    $('availableModels').textContent = '';
    $('availableModels').appendChild(el('option', '', 'Fetch models to see available models'));
    $('availableModels').disabled = true;

    const preset = cfg.providerPreset || (cfg.provider === 'api'
      ? (cfg.baseUrl === 'https://openrouter.ai/api/v1'
        ? 'openrouter'
        : cfg.baseUrl === 'https://api.openai.com/v1'
          ? 'openai'
          : 'custom')
      : (cfg.baseUrl === 'http://127.0.0.1:11434/v1' ? 'ollama' : 'custom'));
    const presetSelect = $('settingPreset');
    for (const option of Array.from(presetSelect.options)) {
      if (option.value.startsWith('custom:')) option.remove();
    }
    for (const provider of state.customProviders) {
      const option = el('option', '', '★ ' + provider.name);
      option.value = 'custom:' + provider.id;
      presetSelect.appendChild(option);
    }
    $('settingPreset').value = preset;
    if (!$('settingPreset').value) $('settingPreset').value = 'custom';
    renderCustomProviders(state.customProviders);
    const box = $('settingsConfig');
    box.textContent = '';
    const rows = [
      ['Endpoint', cfg.baseUrl || ''],
      ['Working folder', cfg.cwd || ''],
      ['Max steps per message', String(cfg.maxSteps ?? '')],
      ['Config file', cfg.settingsFile || ''],
    ];
    for (const [label, value] of rows) {
      const row = el('div', 'cfg-row');
      row.appendChild(el('span', '', label));
      row.appendChild(el('span', 'mono', value));
      box.appendChild(row);
    }
  }

  function syncModelForProvider() {
    const provider = $('settingProvider').value === 'api' ? 'api' : 'local';
    $('settingModel').value = state.models[provider] || '';
    if (provider === 'local') {
      $('settingPreset').value = 'ollama';
      $('settingBaseUrl').value = 'http://127.0.0.1:11434/v1';
      $('settingApiKey').placeholder = 'Optional API key';
    } else {
      $('settingPreset').value = 'openai';
      $('settingBaseUrl').value = 'https://api.openai.com/v1';
      $('settingApiKey').placeholder = 'API key required';
    }
    $('settingsMsg').textContent = '';
    $('settingsMsg').className = 'agent-msg';
  }

  function applyProviderPreset() {
    const preset = $('settingPreset').value;
    const custom = preset.startsWith('custom:')
      ? state.customProviders.find((item) => item.id === preset.slice('custom:'.length))
      : null;
    if (custom) {
      $('settingProvider').value = 'api';
      $('settingBaseUrl').value = custom.baseUrl;
      $('settingModel').value = custom.model;
      $('settingApiKey').value = '';
      $('settingApiKey').placeholder = custom.apiKeyConfigured
        ? 'Saved key configured; enter a new value only to replace it'
        : 'Optional API key';
      $('settingsMsg').textContent = '';
      $('settingsMsg').className = 'agent-msg';
      return;
    }
    const presets = {
      ollama: { provider: 'local', baseUrl: 'http://localhost:11434/v1', model: 'hermes3', keyHint: '' },
      groq: { provider: 'api', baseUrl: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-20b', keyHint: 'GROQ_API_KEY' },
      oneai: { provider: 'api', baseUrl: 'https://api.oneaiapikey.com/v1', model: 'beam-1-0:free', keyHint: 'ONEAI_API_KEY' },
      aion: { provider: 'api', baseUrl: 'https://api.aionlabs.ai/v1', model: 'aion-labs/aion-3.5', keyHint: 'AION_API_KEY' },
      gonka: { provider: 'api', baseUrl: 'https://proxy.gonkabroker.com/v1', model: 'zai-org/GLM-5.3-Flash', keyHint: 'GONKA_API_KEY' },
      openrouter: { provider: 'api', baseUrl: 'https://openrouter.ai/api/v1', model: 'meta-llama/llama-3.3-70b-instruct:free', keyHint: 'OPENROUTER_API_KEY' },
      gemini: { provider: 'api', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/', model: 'gemini-2.0-flash', keyHint: 'GEMINI_API_KEY' },
      openai: { provider: 'api', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
      opencode: { provider: 'api', baseUrl: 'https://api.opencode.zen/v1', model: 'claude-sonnet-4.5', keyHint: 'OPENCODE_API_KEY' },
      lmstudio: { provider: 'api', baseUrl: 'https://api.lmstudio.ai/v1', model: 'bionic/beam-1.0', keyHint: 'LMSTUDIO_API_KEY' },
      ai_gateway: { provider: 'api', baseUrl: 'https://ai-gateway.vercel.dev/v1', model: 'gpt-4o-mini', keyHint: 'AI_GATEWAY_API_KEY' },
      cohere: { provider: 'api', baseUrl: 'https://api.cohere.com/v1', model: 'command-r-plus', keyHint: 'COHERE_API_KEY' },
      venice: { provider: 'api', baseUrl: 'https://api.venice.ai/api/v1', model: 'venice-2.5', keyHint: 'VENICE_API_KEY' },
      custom: { provider: 'api', baseUrl: 'http://localhost:1234/v1', model: 'local-model', keyHint: '' },
    };
    const selected = presets[preset];
    if (!selected) return;
    $('settingProvider').value = selected.provider;
    if (selected.baseUrl) $('settingBaseUrl').value = selected.baseUrl;
    if (selected.model) $('settingModel').value = selected.model;
    $('settingApiKey').value = '';
    $('settingApiKey').placeholder = selected.keyHint
      ? 'API key required (or set ' + selected.keyHint + ')'
      : selected.provider === 'api'
        ? 'API key required'
      : 'Optional API key';
    $('settingsMsg').textContent = '';
  }

  async function submitSettings(event) {
    event.preventDefault();
    const button = $('settingSave');
    const msg = $('settingsMsg');
    const provider = $('settingProvider').value;
    const model = $('settingModel').value.trim();
    const baseUrl = $('settingBaseUrl').value.trim();
    const apiKey = $('settingApiKey').value.trim();
    if (!model) {
      msg.className = 'agent-msg';
      msg.textContent = 'Model is required.';
      return;
    }
    if (!baseUrl) {
      msg.className = 'agent-msg';
      msg.textContent = 'Base URL is required.';
      return;
    }
    button.disabled = true;
    msg.className = 'agent-msg';
    msg.textContent = 'Saving…';
    try {
      const res = await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider,
          providerPreset: $('settingPreset').value,
          model,
          baseUrl,
          apiKey,
          removeApiKey: $('removeApiKey').checked,
          cwd: $('settingCwd').value.trim(),
          maxSteps: Number($('settingMaxSteps').value),
          requestTimeoutMs: Number($('settingRequestTimeout').value),
          commandTimeoutSeconds: Number($('settingCommandTimeout').value),
          maxOutputChars: Number($('settingMaxOutput').value),
          maxFileChars: Number($('settingMaxFile').value),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
      await loadStatus();
      $('removeApiKey').checked = false;
      msg.className = 'agent-msg ok';
      msg.textContent = 'Saved. New messages use ' + providerName(data.settings.provider) + ' · ' + data.settings.model + '.';
    } catch (error) {
      msg.className = 'agent-msg';
      msg.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  }

  async function checkProvider(fetchList) {
    const button = fetchList ? $('fetchModels') : $('testProvider');
    const msg = $('settingsMsg');
    const provider = $('settingProvider').value;
    const baseUrl = $('settingBaseUrl').value.trim();
    const apiKey = $('settingApiKey').value.trim();
    if (!baseUrl) {
      msg.className = 'agent-msg';
      msg.textContent = 'Base URL is required.';
      return;
    }
    button.disabled = true;
    msg.className = 'agent-msg';
    msg.textContent = fetchList ? 'Fetching models…' : 'Testing connection…';
    try {
      const res = await fetch(fetchList ? '/api/providers/models' : '/api/providers/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider, baseUrl, apiKey }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
      if (fetchList) {
        const select = $('availableModels');
        select.textContent = '';
        if (data.models.length === 0) {
          select.appendChild(el('option', '', 'No models returned by provider'));
          select.disabled = true;
        } else {
          select.appendChild(el('option', '', 'Choose a model'));
          for (const model of data.models) {
            const option = el('option', '', model);
            option.value = model;
            select.appendChild(option);
          }
          select.disabled = false;
        }
        msg.className = 'agent-msg ok';
        msg.textContent = data.models.length
          ? 'Fetched ' + data.models.length + ' model' + (data.models.length === 1 ? '' : 's') + '.'
          : 'Connected, but the provider returned no models.';
      } else {
        msg.className = 'agent-msg ok';
        msg.textContent = 'Connection successful. ' + data.models.length + ' model' + (data.models.length === 1 ? '' : 's') + ' available.';
      }
    } catch (error) {
      msg.className = 'agent-msg';
      msg.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  }

  function renderCustomProviders(providers) {
    const box = $('customProvidersList');
    box.textContent = '';
    if (!providers.length) {
      box.appendChild(el('p', 'muted', 'No custom providers saved yet.'));
      return;
    }
    for (const provider of providers) {
      const row = el('div', 'custom-provider-item');
      const info = el('div', 'custom-provider-info');
      info.appendChild(el('strong', 'mono', provider.name));
      info.appendChild(el('span', 'mono', provider.model + ' · ' + provider.baseUrl));
      const actions = el('div', 'agent-actions');
      const use = el('button', 'agent-cancel', 'Use');
      use.type = 'button';
      use.dataset.action = 'use';
      use.dataset.id = provider.id;
      const remove = el('button', 'agent-cancel provider-delete', 'Delete');
      remove.type = 'button';
      remove.dataset.action = 'delete';
      remove.dataset.id = provider.id;
      actions.append(use, remove);
      row.append(info, actions);
      box.appendChild(row);
    }
  }

  async function connectCustomProvider() {
    const button = $('providerConnect');
    const msg = $('providerMsg');
    const baseUrl = $('providerBaseUrl').value.trim();
    const apiKey = $('providerApiKey').value.trim();
    if (!baseUrl) {
      msg.textContent = 'Base URL is required.';
      return;
    }
    button.disabled = true;
    msg.className = 'agent-msg';
    msg.textContent = 'Connecting and fetching models…';
    try {
      const res = await fetch('/api/providers/models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'api', baseUrl, apiKey }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
      state.discoveredProviderModels = data.models;
      const select = $('providerModels');
      select.textContent = '';
      if (!data.models.length) {
        select.appendChild(el('option', '', 'Provider returned no models'));
        select.disabled = true;
        $('providerAdd').disabled = true;
        msg.textContent = 'Connected, but the provider returned no models.';
        return;
      }
      select.appendChild(el('option', '', 'Choose a model'));
      for (const model of data.models) {
        const option = el('option', '', model);
        option.value = model;
        select.appendChild(option);
      }
      select.disabled = false;
      msg.className = 'agent-msg ok';
      msg.textContent = 'Connected. Found ' + data.models.length + ' model' + (data.models.length === 1 ? '' : 's') + '.';
    } catch (error) {
      state.discoveredProviderModels = [];
      msg.className = 'agent-msg';
      msg.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  }

  async function addCustomProvider(event) {
    event.preventDefault();
    const msg = $('providerMsg');
    const name = $('providerName').value.trim();
    const baseUrl = $('providerBaseUrl').value.trim();
    const apiKey = $('providerApiKey').value.trim();
    const model = $('providerModels').value;
    if (!name || !baseUrl || !model) {
      msg.className = 'agent-msg';
      msg.textContent = 'Provider name, base URL, and a fetched model are required.';
      return;
    }
    const button = $('providerAdd');
    button.disabled = true;
    msg.textContent = 'Saving provider…';
    try {
      const res = await fetch('/api/providers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, baseUrl, apiKey, model, models: state.discoveredProviderModels }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
      $('providerForm').reset();
      $('providerModels').textContent = '';
      $('providerModels').appendChild(el('option', '', 'Connect to load models'));
      $('providerModels').disabled = true;
      state.discoveredProviderModels = [];
      await loadStatus();
      $('settingPreset').value = 'custom:' + data.provider.id;
      applyProviderPreset();
      await submitSettings({ preventDefault() {} });
      msg.className = 'agent-msg ok';
      msg.textContent = 'Saved and selected provider "' + data.provider.name + '".';
    } catch (error) {
      msg.className = 'agent-msg';
      msg.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  }

  async function handleCustomProviderAction(event) {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const provider = state.customProviders.find((item) => item.id === button.dataset.id);
    if (!provider) return;
    if (button.dataset.action === 'use') {
      $('settingPreset').value = 'custom:' + provider.id;
      applyProviderPreset();
      await submitSettings({ preventDefault() {} });
      return;
    }
    if (button.dataset.action === 'delete' && window.confirm('Delete custom provider "' + provider.name + '"?')) {
      button.disabled = true;
      try {
        const res = await fetch('/api/providers/' + encodeURIComponent(provider.id), { method: 'DELETE' });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
        await loadStatus();
      } catch (error) {
        $('settingsMsg').className = 'agent-msg';
        $('settingsMsg').textContent = error.message;
      } finally {
        button.disabled = false;
      }
    }
  }

  function showView(name) {
    const names = ['dashboard', 'agents', 'workspace', 'marketplace', 'settings'];
    const next = names.includes(name) ? name : 'dashboard';
    state.view = next;
    for (const view of names) {
      const node = $('view-' + view);
      if (node) node.classList.toggle('hidden', view !== next);
    }
    for (const button of document.querySelectorAll('#sideNav .navbtn[data-view]')) {
      const on = button.dataset.view === next;
      button.classList.toggle('on', on);
      if (on) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
    if (next === 'workspace') input.focus();
  }

  function renderAgents(subagents) {
    state.agents = Array.isArray(subagents) ? subagents : [];
    const box = $('agentsList');
    box.textContent = '';
    if (state.agents.length === 0) {
      box.appendChild(el('p', 'muted', 'No sub-agents yet. Ask JARVIS to create one, or use the form below.'));
      if (state.editing) cancelEdit();
      return;
    }
    if (state.editing && !state.agents.some((agent) => agent.name === state.editing)) cancelEdit();
    for (const agent of state.agents) {
      const item = el('div', 'agent-item');
      const top = el('div', 'agent-top');
      top.appendChild(el('span', 'agent-name mono', agent.name));
      const btns = el('div', 'agent-btns');
      const edit = el('button', 'agent-edit', '✎');
      edit.type = 'button';
      edit.dataset.name = agent.name;
      edit.title = 'Edit ' + agent.name;
      edit.setAttribute('aria-label', 'Edit ' + agent.name);
      btns.appendChild(edit);
      const del = el('button', 'agent-del', '×');
      del.type = 'button';
      del.dataset.name = agent.name;
      del.title = 'Delete ' + agent.name;
      del.setAttribute('aria-label', 'Delete ' + agent.name);
      btns.appendChild(del);
      top.appendChild(btns);
      item.appendChild(top);
      item.appendChild(el('div', 'agent-desc', agent.description));
      const meta = (agent.tools || []).join(', ') + (agent.model ? ' · ' + agent.model : '');
      item.appendChild(el('div', 'agent-meta mono', meta));
      box.appendChild(item);
    }
  }

  function setCheckedTools(tools) {
    for (const checkbox of document.querySelectorAll('#agentTools input[type="checkbox"]')) {
      checkbox.checked = (tools || []).includes(checkbox.value);
    }
  }

  function startEdit(name) {
    const agent = state.agents.find((item) => item.name === name);
    if (!agent) return;
    state.editing = agent.name;
    $('agentName').value = agent.name;
    $('agentName').disabled = true;
    $('agentDesc').value = agent.description || '';
    $('agentInstructions').value = agent.instructions || '';
    $('agentModel').value = agent.model || '';
    setCheckedTools(agent.tools);
    $('agentCreate').textContent = 'Save changes';
    $('agentCancel').hidden = false;
    $('agentMsg').textContent = 'Editing sub-agent "' + agent.name + '".';
    $('agentDesc').focus();
  }

  function cancelEdit() {
    state.editing = null;
    $('agentForm').reset();
    $('agentName').disabled = false;
    setCheckedTools(['shell', 'read_file', 'write_file', 'edit_file', 'list_dir']);
    $('agentCreate').textContent = 'Create sub-agent';
    $('agentCancel').hidden = true;
    $('agentMsg').textContent = '';
  }

  async function loadAgents() {
    try {
      const res = await fetch('/api/agents');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
      renderAgents(data.subagents);
    } catch (error) {
      $('agentsList').textContent = 'Cannot load sub-agents: ' + error.message;
    }
  }

  async function createAgent(event) {
    event.preventDefault();
    const button = $('agentCreate');
    const msg = $('agentMsg');
    const editing = state.editing;
    const name = editing || $('agentName').value.trim();
    const description = $('agentDesc').value.trim();
    const instructions = $('agentInstructions').value.trim();
    const model = $('agentModel').value.trim();
    const tools = Array.from(document.querySelectorAll('#agentTools input:checked')).map((box) => box.value);
    if (!name || !description || !instructions) {
      msg.textContent = 'Name, description, and instructions are required.';
      return;
    }
    if (tools.length === 0) {
      msg.textContent = 'Select at least one tool.';
      return;
    }
    button.disabled = true;
    msg.textContent = 'Saving…';
    try {
      const url = editing ? '/api/agents/' + encodeURIComponent(editing) : '/api/agents';
      const res = await fetch(url, {
        method: editing ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(editing ? { description, instructions, model, tools } : { name, description, instructions, model, tools }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
      cancelEdit();
      msg.textContent = (editing ? 'Updated sub-agent "' : 'Created sub-agent "') + data.agent.name + '".';
      await loadAgents();
    } catch (error) {
      msg.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  }

  async function deleteAgent(name) {
    if (!window.confirm('Delete sub-agent "' + name + '"?')) return;
    try {
      const res = await fetch('/api/agents/' + encodeURIComponent(name), { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
      $('agentMsg').textContent = 'Deleted sub-agent "' + data.deleted + '".';
      await loadAgents();
    } catch (error) {
      $('agentMsg').textContent = error.message;
    }
  }

  async function loadStatus() {
    try {
      const res = await fetch('/api/status');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
      renderEngine(data);
      renderSettings(data);
      renderDoctor(data.doctor);
      renderStats(data.stats);
      renderTools(data.tools);
    } catch (error) {
      $('engine').textContent = 'Status is not available: ' + error.message;
    }
  }

  async function refreshDoctor() {
    const button = $('refreshDoctor');
    button.disabled = true;
    button.textContent = 'Checking…';
    try {
      const res = await fetch('/api/doctor');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
      renderDoctor(data);
    } catch (error) {
      $('doctor').textContent = 'Check failed: ' + error.message;
    } finally {
      button.disabled = false;
      button.textContent = 'Refresh';
    }
  }

  function updateBusy() {
    sendBtn.disabled = state.busy;
    input.disabled = state.busy;
    input.placeholder = state.busy ? 'JARVIS is working…' : 'Ask JARVIS to do something on your PC…';
  }

  async function send() {
    if (state.busy) return;
    const text = input.value.trim();
    if (!text) return;

    state.busy = true;
    input.value = '';
    autoGrow();
    updateBusy();
    addMessage('user', text);

    const activityTimer = setInterval(pollActivity, 250);
    await pollActivity();
    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text }),
      });
      let data;
      try {
        data = await res.json();
      } catch {
        data = { error: 'The server returned an invalid reply (HTTP ' + res.status + ').' };
      }

      await pollActivity();
      for (const tool of data.tools || []) addTool(tool);

      if (!res.ok) {
        addError(data.error || ('Request failed (HTTP ' + res.status + ').'));
      } else if (data.reply) {
        addMessage('ai', data.reply);
      } else {
        addMessage('ai', '(The model returned an empty reply.)');
      }
      if (data.stats) renderStats(data.stats);
      await loadAgents();
    } catch (error) {
      addError('Cannot reach the JARVIS server. Is the terminal still open? (' + error.message + ')');
    } finally {
      clearInterval(activityTimer);
      await pollActivity();
      state.busy = false;
      updateBusy();
      input.focus();
    }
  }

  async function newChat() {
    if (state.busy) return;
    showView('workspace');
    try {
      await fetch('/api/clear', { method: 'POST' });
    } catch {
      // The stream is still cleared locally.
    }
    stream.textContent = '';
    state.logIndex = 0;
    state.activityCursor = 0;
    state.toolCards.clear();
    state.activityPollWarning = false;
    addIntro();
    renderStats({ messages: 0, toolCalls: 0, toolMs: 0, tokens: 0 });
    input.focus();
  }

  function autoGrow() {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 160) + 'px';
  }

  sendBtn.addEventListener('click', send);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      send();
    }
  });
  input.addEventListener('input', autoGrow);
  $('newChat').addEventListener('click', newChat);
  $('refreshDoctor').addEventListener('click', refreshDoctor);
  $('settingsForm').addEventListener('submit', submitSettings);
  $('settingProvider').addEventListener('change', syncModelForProvider);
  $('settingPreset').addEventListener('change', applyProviderPreset);
  $('providerConnect').addEventListener('click', connectCustomProvider);
  $('providerForm').addEventListener('submit', addCustomProvider);
  $('customProvidersList').addEventListener('click', handleCustomProviderAction);
  $('providerModels').addEventListener('change', () => {
    $('providerAdd').disabled = !$('providerModels').value;
  });
  $('testProvider').addEventListener('click', () => checkProvider(false));
  $('fetchModels').addEventListener('click', () => checkProvider(true));
  $('availableModels').addEventListener('change', () => {
    if ($('availableModels').value) $('settingModel').value = $('availableModels').value;
  });
  $('agentForm').addEventListener('submit', createAgent);
  $('agentCancel').addEventListener('click', cancelEdit);
  $('agentsList').addEventListener('click', (event) => {
    const edit = event.target.closest('.agent-edit');
    if (edit) {
      startEdit(edit.dataset.name);
      return;
    }
    const button = event.target.closest('.agent-del');
    if (button) deleteAgent(button.dataset.name);
  });
  $('sideNav').addEventListener('click', (event) => {
    const button = event.target.closest('.navbtn[data-view]');
    if (button) showView(button.dataset.view);
  });
  $('examples').addEventListener('click', (event) => {
    const button = event.target.closest('.example');
    if (!button || state.busy) return;
    showView('workspace');
    input.value = button.textContent.trim();
    autoGrow();
    input.focus();
  });

  showView('dashboard');
  addIntro();
  loadStatus();
  loadAgents();
})();
