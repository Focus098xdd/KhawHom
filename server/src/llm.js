import { ProviderError, entryLabel, httpError } from './chain.js';

const MOCK_REPLY = 'ตอนนี้ข้าวหอมต่อโมเดลภาษาไม่ได้เลยค่ะ ลองเช็กอินเทอร์เน็ตหรือ API key ในหน้าตั้งค่านะคะ';

// Resolves base URL + auth for a chain entry; a missing key skips the entry without a network call.
export function endpoint(config, secrets, entry) {
  const provider = config.providers[entry.provider];
  if (!provider) throw new ProviderError(`ไม่รู้จัก provider "${entry.provider}"`);
  const headers = {};
  if (provider.keyName) {
    const key = secrets.get(provider.keyName);
    if (!key) throw new ProviderError(`ยังไม่ได้ตั้ง ${provider.keyName}`);
    headers.Authorization = `Bearer ${key}`;
  }
  return { baseUrl: provider.baseUrl.replace(/\/$/, ''), headers };
}

// fetch with a deadline that restarts on every keepAlive(), so long streams survive but stalls do not.
export async function timedFetch(url, init, { timeoutMs, signal }) {
  const stall = new AbortController();
  let timer;
  const keepAlive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => stall.abort(new ProviderError(`หมดเวลา ${timeoutMs} ms`, { retryable: true })), timeoutMs);
  };
  const done = () => clearTimeout(timer);
  const rethrow = (err) => {
    done();
    if (signal?.aborted) throw signal.reason;
    if (stall.signal.aborted) throw stall.signal.reason;
    if (err instanceof ProviderError) throw err;
    throw new ProviderError(`เครือข่าย: ${err.cause?.code ?? err.message}`, { retryable: true });
  };
  keepAlive();
  try {
    const res = await fetch(url, { ...init, signal: signal ? AbortSignal.any([signal, stall.signal]) : stall.signal });
    if (!res.ok) {
      const reset = Number(res.headers.get('x-ratelimit-reset')) - Date.now(); // OpenRouter's free plan names the moment instead of the wait
      throw httpError(res.status, (await res.text()).slice(0, 300), res.headers.get('retry-after') ?? (reset > 0 ? reset / 1000 : null));
    }
    return { res, keepAlive, done, rethrow };
  } catch (err) {
    return rethrow(err);
  }
}

export async function* sseData(body, onChunk) {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of body) {
    onChunk?.();
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop();
    for (const line of lines) if (line.startsWith('data:')) yield line.slice(5).trim();
  }
  if (buffer.startsWith('data:')) yield buffer.slice(5).trim();
}

export class Llm {
  constructor({ getConfig, secrets, runner }) {
    Object.assign(this, { getConfig, secrets, runner });
  }

  /**
   * @param validateToolCall (name, args) => error string | null. A failure counts as a provider failure.
   * @param onReset called when text already streamed must be discarded because the provider failed mid-answer.
   */
  async chat({ task, messages, tools = [], toolChoice, validateToolCall, onDelta, onReset, signal }) {
    const config = this.getConfig();
    let streamed = false;
    const { value, entry, failures } = await this.runner.run(task, config.chains[task], async (entry) => {
      if (streamed) { onReset?.(); streamed = false; }
      const result = entry.provider === 'mock'
        ? { content: MOCK_REPLY, toolCalls: [] }
        : await this.#request(config, entry, { messages, tools, toolChoice, signal, onDelta: (d) => { streamed = true; onDelta?.(d); } });
      if (entry.provider === 'mock') onDelta?.(MOCK_REPLY);
      for (const call of result.toolCalls) {
        const problem = parseArgs(call) ?? validateToolCall?.(call.name, call.args);
        if (problem) throw new ProviderError(`tool call ไม่ถูกต้อง (${call.name}): ${problem}`, { retryable: true });
      }
      if (!result.content && !result.toolCalls.length) throw new ProviderError('คำตอบว่างเปล่า', { retryable: true });
      return result;
    }, { signal });
    return { ...value, provider: entry.provider, model: entry.model ?? null, label: entryLabel(entry), isFallback: entry !== config.chains[task][0], fallbacks: failures };
  }

  async #request(config, entry, { messages, tools, toolChoice, signal, onDelta }) {
    const { baseUrl, headers } = endpoint(config, this.secrets, entry);
    const body = { model: entry.model, messages, stream: true, ...entry.params };
    if (tools.length) Object.assign(body, { tools }, toolChoice && { tool_choice: toolChoice });
    const { res, keepAlive, done, rethrow } = await timedFetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    }, { timeoutMs: entry.timeoutMs ?? config.retry.timeoutMs, signal });

    let content = '';
    let finished = false;
    const calls = [];
    try {
      for await (const data of sseData(res.body, keepAlive)) {
        if (data === '[DONE]') { finished = true; break; }
        let json;
        try { json = JSON.parse(data); } catch { throw new ProviderError('สตรีมส่ง JSON เสีย', { retryable: true }); }
        if (json.error) throw httpError(Number(json.error.code) || 502, json.error.message ?? 'stream error');
        const choice = json.choices?.[0];
        if (!choice) continue;
        if (choice.finish_reason === 'error') throw new ProviderError('provider หยุดกลางคัน', { retryable: true });
        if (choice.finish_reason) finished = true;
        if (choice.delta?.content) { content += choice.delta.content; onDelta(choice.delta.content); }
        for (const part of choice.delta?.tool_calls ?? []) {
          const call = (calls[part.index ?? 0] ??= { id: '', name: '', rawArgs: '' });
          if (part.id) call.id = part.id;
          if (part.function?.name) call.name += part.function.name;
          if (part.function?.arguments) call.rawArgs += part.function.arguments;
        }
      }
    } catch (err) {
      return rethrow(err);
    }
    done();
    if (!finished) throw new ProviderError('สตรีมขาดก่อนจบคำตอบ', { retryable: true });
    const toolCalls = calls.filter(Boolean);
    toolCalls.forEach((c, i) => { c.id ||= `call_${Date.now()}_${i}`; });
    return { content, toolCalls };
  }
}

function parseArgs(call) {
  try {
    call.args = JSON.parse(call.rawArgs || '{}');
    return call.args && typeof call.args === 'object' && !Array.isArray(call.args) ? null : 'arguments ไม่ใช่ object';
  } catch {
    return 'arguments ไม่ใช่ JSON';
  }
}
