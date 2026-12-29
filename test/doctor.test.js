import test from 'node:test';
import assert from 'node:assert/strict';
import process from 'node:process';
import { formatDoctorReport, runDoctor } from '../src/doctor.js';
import { main } from '../src/cli.js';

function listReply(ids) {
  return {
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({
        object: 'list',
        data: ids.map((id) => ({ id, object: 'model' })),
      }),
  };
}

function statusOf(report, name) {
  const check = report.checks.find((item) => item.name === name);
  assert.ok(check, `missing check: ${name}`);
  return check;
}

function captureOutput() {
  let text = '';
  return {
    stream: {
      write(chunk) {
        text += chunk;
        return true;
      },
    },
    get text() {
      return text;
    },
  };
}

test('doctor passes all checks for a reachable local endpoint with the configured model', async () => {
  let request;
  const fetchImpl = async (url, options) => {
    request = { url, options };
    return listReply(['qwen2.5-coder:7b', 'llama3.2:latest']);
  };

  const report = await runDoctor({ env: {}, cwd: process.cwd(), fetchImpl });

  assert.equal(report.ok, true);
  assert.equal(report.failed, 0);
  assert.deepEqual(
    report.checks.map((check) => check.status),
    ['pass', 'pass', 'pass', 'pass'],
  );
  assert.equal(request.url, 'http://127.0.0.1:11434/v1/models');
  assert.equal(request.options.method, 'GET');
  assert.equal('Authorization' in request.options.headers, false);
  assert.match(statusOf(report, 'Node.js').detail, /18 or newer is needed/);
  assert.match(statusOf(report, 'API settings').detail, /Provider "local"/);
  assert.match(statusOf(report, 'Configured model').detail, /qwen2\.5-coder:7b.*available/);

  const text = formatDoctorReport(report);
  assert.match(text, /JARVIS doctor/);
  assert.match(text, /\[PASS\] Node\.js:/);
  assert.match(text, /\[PASS\] API settings:/);
  assert.match(text, /\[PASS\] Model endpoint:/);
  assert.match(text, /\[PASS\] Configured model:/);
  assert.match(text, /All checks passed\. You can run "jarvis"\./);
  assert.doesNotMatch(text, /\[FAIL\]/);
});

test('doctor fails when the configured local model is missing and gives the pull fix', async () => {
  const fetchImpl = async (url) => {
    assert.equal(url, 'http://127.0.0.1:11434/v1/models');
    return listReply(['llama3.2:latest', 'qwen2.5-coder:14b']);
  };

  const report = await runDoctor({
    env: { JARVIS_LOCAL_MODEL: 'qwen2.5-coder:7b' },
    cwd: process.cwd(),
    fetchImpl,
  });

  assert.equal(report.ok, false);
  assert.equal(report.failed, 1);
  const modelCheck = statusOf(report, 'Configured model');
  assert.equal(modelCheck.status, 'fail');
  assert.match(modelCheck.detail, /not in the endpoint model list/);
  assert.match(modelCheck.detail, /llama3\.2:latest/);
  assert.match(modelCheck.detail, /qwen2\.5-coder:14b/);
  assert.ok(modelCheck.fix.some((line) => line.includes('ollama pull qwen2.5-coder:7b')));
  assert.equal(statusOf(report, 'Model endpoint').status, 'pass');

  const text = formatDoctorReport(report);
  assert.match(text, /Fix: Run "ollama pull qwen2\.5-coder:7b"/);
  assert.match(text, /1 check failed\. Fix the items marked FAIL/);
  assert.match(text, /run "jarvis --doctor" again/);
});

test('doctor fails clearly when the local endpoint cannot be reached', async () => {
  const fetchImpl = async () => {
    const error = new TypeError('fetch failed');
    error.cause = new Error('connect ECONNREFUSED 127.0.0.1:11434');
    throw error;
  };

  const report = await runDoctor({ env: {}, cwd: process.cwd(), fetchImpl });

  assert.equal(report.ok, false);
  assert.equal(report.failed, 1);
  const endpoint = statusOf(report, 'Model endpoint');
  assert.equal(endpoint.status, 'fail');
  assert.match(endpoint.detail, /Cannot reach http:\/\/127\.0\.0\.1:11434\/v1\/models/);
  assert.match(endpoint.detail, /ECONNREFUSED/);
  assert.ok(endpoint.fix.some((line) => line.includes('ollama serve')));
  assert.ok(endpoint.fix.some((line) => line.includes('JARVIS_LOCAL_BASE_URL')));
  assert.equal(statusOf(report, 'Configured model').status, 'skip');

  const text = formatDoctorReport(report);
  assert.match(text, /\[FAIL\] Model endpoint:/);
  assert.match(text, /\[SKIP\] Configured model:/);
});

test('doctor gives a base URL fix when the endpoint returns 404', async () => {
  const fetchImpl = async () => ({
    ok: false,
    status: 404,
    text: async () => '404 page not found',
  });

  const report = await runDoctor({
    env: { JARVIS_LOCAL_BASE_URL: 'http://127.0.0.1:11434' },
    cwd: process.cwd(),
    fetchImpl,
  });

  assert.equal(report.ok, false);
  const endpoint = statusOf(report, 'Model endpoint');
  assert.equal(endpoint.status, 'fail');
  assert.match(endpoint.detail, /GET http:\/\/127\.0\.0\.1:11434\/models returned HTTP 404: 404 page not found/);
  assert.ok(endpoint.fix.some((line) => line.includes('http://127.0.0.1:11434/v1')));
  assert.equal(statusOf(report, 'Configured model').status, 'skip');
});

test('doctor reports a missing API key and still checks the API endpoint', async () => {
  let request;
  const fetchImpl = async (url, options) => {
    request = { url, options };
    return listReply(['gpt-4o-mini']);
  };

  const report = await runDoctor({
    env: { JARVIS_PROVIDER: 'api' },
    cwd: process.cwd(),
    fetchImpl,
  });

  assert.equal(report.ok, false);
  assert.equal(report.checks[0].status, 'pass');
  const settings = statusOf(report, 'API settings');
  assert.equal(settings.status, 'fail');
  assert.match(settings.detail, /JARVIS_API_KEY is not set/);
  assert.ok(settings.fix.some((line) => line.includes('Add JARVIS_API_KEY to .env or export it')));
  assert.equal(request.url, 'https://api.openai.com/v1/models');
  assert.equal('Authorization' in request.options.headers, false);
  assert.equal(statusOf(report, 'Model endpoint').status, 'pass');
  assert.equal(statusOf(report, 'Configured model').status, 'pass');
});

test('doctor sends the API key in API mode and gives a key fix on 401', async () => {
  let request;
  const fetchImpl = async (url, options) => {
    request = { url, options };
    return {
      ok: false,
      status: 401,
      text: async () => JSON.stringify({ error: { message: 'invalid api key' } }),
    };
  };

  const report = await runDoctor({
    env: {
      JARVIS_PROVIDER: 'api',
      JARVIS_API_KEY: 'secret-key',
      JARVIS_API_BASE_URL: 'https://api.example.test/v1',
      JARVIS_API_MODEL: 'model-x',
    },
    cwd: process.cwd(),
    fetchImpl,
  });

  assert.equal(report.ok, false);
  assert.equal(request.url, 'https://api.example.test/v1/models');
  assert.equal(request.options.headers.Authorization, 'Bearer secret-key');
  assert.equal(statusOf(report, 'API settings').status, 'pass');
  const endpoint = statusOf(report, 'Model endpoint');
  assert.equal(endpoint.status, 'fail');
  assert.match(endpoint.detail, /HTTP 401: invalid api key/);
  assert.ok(endpoint.fix.some((line) => line.includes('JARVIS_API_KEY')));
  assert.equal(statusOf(report, 'Configured model').status, 'skip');
  assert.doesNotMatch(formatDoctorReport(report), /secret-key/);
});

test('doctor rejects placeholder API keys and invalid base URLs', async () => {
  let fetchCalls = 0;
  const fetchImpl = async () => {
    fetchCalls += 1;
    return listReply([]);
  };

  const placeholder = await runDoctor({
    env: { JARVIS_PROVIDER: 'api', JARVIS_API_KEY: 'your_api_key_here' },
    cwd: process.cwd(),
    fetchImpl,
  });
  assert.equal(placeholder.ok, false);
  const placeholderSettings = statusOf(placeholder, 'API settings');
  assert.equal(placeholderSettings.status, 'fail');
  assert.match(placeholderSettings.detail, /example or placeholder value/);
  assert.ok(placeholderSettings.fix.some((line) => line.includes('Replace JARVIS_API_KEY')));
  assert.equal(fetchCalls, 1);

  fetchCalls = 0;
  const badUrl = await runDoctor({
    env: {
      JARVIS_PROVIDER: 'api',
      JARVIS_API_KEY: 'real-key',
      JARVIS_API_BASE_URL: 'not a url',
    },
    cwd: process.cwd(),
    fetchImpl,
  });
  assert.equal(badUrl.ok, false);
  const badSettings = statusOf(badUrl, 'API settings');
  assert.equal(badSettings.status, 'fail');
  assert.match(badSettings.detail, /not a valid http\(s\) URL/);
  assert.ok(badSettings.fix.some((line) => line.includes('JARVIS_API_BASE_URL')));
  assert.equal(statusOf(badUrl, 'Model endpoint').status, 'skip');
  assert.equal(statusOf(badUrl, 'Configured model').status, 'skip');
  assert.equal(fetchCalls, 0);
});

test('doctor fails for an old Node.js version and prints the upgrade fix', async () => {
  const report = await runDoctor({
    env: {},
    cwd: process.cwd(),
    fetchImpl: async () => listReply(['qwen2.5-coder:7b']),
    nodeVersion: 'v16.20.0',
  });

  assert.equal(report.ok, false);
  const node = statusOf(report, 'Node.js');
  assert.equal(node.status, 'fail');
  assert.match(node.detail, /v16\.20\.0 is older than 18/);
  assert.ok(node.fix.some((line) => line.includes('Node.js 18 or newer')));
  assert.match(formatDoctorReport(report), /\[FAIL\] Node\.js: v16\.20\.0/);
});

test('doctor handles an invalid provider without crashing', async () => {
  const report = await runDoctor({
    env: { JARVIS_PROVIDER: 'cloud' },
    cwd: process.cwd(),
    fetchImpl: async () => {
      throw new Error('fetch must not run for an invalid provider');
    },
  });

  assert.equal(report.ok, false);
  assert.equal(report.checks[0].status, 'pass');
  const settings = statusOf(report, 'API settings');
  assert.equal(settings.status, 'fail');
  assert.match(settings.detail, /Unknown provider "cloud"/);
  assert.ok(settings.fix.some((line) => line.includes('--provider local or --provider api')));
  assert.equal(statusOf(report, 'Model endpoint').status, 'skip');
  assert.equal(statusOf(report, 'Configured model').status, 'skip');
});

test('jarvis --doctor prints the report and uses the exit code', async () => {
  const output = captureOutput();
  const errorOutput = captureOutput();

  const passCode = await main(['--doctor'], {
    env: {},
    cwd: process.cwd(),
    fetchImpl: async () => listReply(['qwen2.5-coder:7b']),
    output: output.stream,
    errorOutput: errorOutput.stream,
    loadEnv: false,
  });

  assert.equal(passCode, 0);
  assert.match(output.text, /JARVIS doctor/);
  assert.match(output.text, /\[PASS\] Configured model: Model "qwen2\.5-coder:7b" is available\./);
  assert.match(output.text, /All checks passed/);
  assert.equal(errorOutput.text, '');

  const failOutput = captureOutput();
  const failCode = await main(['--doctor'], {
    env: { JARVIS_PROVIDER: 'api' },
    cwd: process.cwd(),
    fetchImpl: async () => listReply(['gpt-4o-mini']),
    output: failOutput.stream,
    errorOutput: errorOutput.stream,
    loadEnv: false,
  });

  assert.equal(failCode, 1);
  assert.match(failOutput.text, /\[FAIL\] API settings: JARVIS_API_KEY is not set\./);
  assert.match(failOutput.text, /1 check failed/);
});
