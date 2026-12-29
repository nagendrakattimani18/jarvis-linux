function extractErrorMessage(text) {
  try {
    const data = JSON.parse(text);
    return data?.error?.message || data?.message || text;
  } catch {
    return text;
  }
}

export async function chatCompletion({ config, messages, tools, fetchImpl = fetch }) {
  const url = `${config.baseUrl}/chat/completions`;
  const headers = { 'Content-Type': 'application/json' };
  if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;

  // tool_choice is omitted on purpose: Ollama's OpenAI-compatible endpoint
  // does not support it, and OpenAI defaults to automatic tool choice.
  const body = {
    model: config.model,
    messages,
    tools,
    stream: false,
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.requestTimeoutMs);

  let response;
  let raw;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    raw = await response.text();
  } catch (error) {
    const reason =
      error?.name === 'AbortError'
        ? `Request timed out after ${config.requestTimeoutMs} ms.`
        : error?.cause?.message || error?.message || String(error);
    const hint =
      config.provider === 'local'
        ? ` Cannot reach the local model at ${url}. Check that Ollama is running ("ollama serve") and the model is pulled ("ollama pull ${config.model}").`
        : ' Check JARVIS_API_BASE_URL and your network connection.';
    throw new Error(`Model request failed: ${reason}.${hint}`);
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    const message = extractErrorMessage(raw).slice(0, 2000);
    throw new Error(`Model API error ${response.status}: ${message}`);
  }

  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error(`Model API returned invalid JSON: ${raw.slice(0, 500)}`);
  }

  const message = data?.choices?.[0]?.message;
  if (!message || typeof message !== 'object') {
    throw new Error(`Model API returned no message: ${raw.slice(0, 500)}`);
  }

  return { message, usage: data.usage || null, model: data.model || config.model };
}
