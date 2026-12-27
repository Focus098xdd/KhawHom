// Runs an ordered provider list with retry, cooldown and fallback. Shared by LLM, STT and TTS.

export class ProviderError extends Error {
  constructor(message, { status, retryable = false, cooldown = retryable, retryAfterMs } = {}) {
    super(message);
    this.name = 'ProviderError';
    Object.assign(this, { status, retryable, cooldown, retryAfterMs });
  }
}

export class ChainExhaustedError extends Error {
  constructor(task, attempts) {
    super(`ทุก provider ของ "${task}" ใช้ไม่ได้: ${attempts.map((a) => `${a.label}: ${a.error}`).join(' | ') || 'ไม่มีรายการใน chain'}`);
    this.name = 'ChainExhaustedError';
    this.attempts = attempts;
  }
}

export const entryLabel = (e) => [e.provider, e.model, e.voice].filter(Boolean).join('/');

export function httpError(status, message, retryAfter) {
  const seconds = Number(retryAfter);
  // Groq reports a malformed tool call as HTTP 400 tool_use_failed: worth another roll of the dice.
  const badToolCall = status === 400 && /tool_use_failed|tool call validation/i.test(message);
  return new ProviderError(`HTTP ${status} ${message}`.slice(0, 400), {
    status,
    retryable: status === 408 || status === 429 || status >= 500 || badToolCall,
    retryAfterMs: retryAfter && Number.isFinite(seconds) ? seconds * 1000 : undefined,
  });
}

const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    const onAbort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });

const LAST_WAIT_MS = 30_000; // free plans often ask for 5-27 s; waiting beats dropping what the user said

export class ChainRunner {
  constructor({ retry, log, onWait, now = Date.now }) {
    this.onWait = onWait;
    this.retry = retry; // () => ({ attempts, backoffMs, maxWaitMs, cooldownMs })
    this.log = log;
    this.now = now;
    this.cooling = new Map(); // label -> { until, strikes }
  }

  // Cooling providers are tried after healthy ones but before the canned mock reply.
  order(entries) {
    const rank = (e) => (e.provider === 'mock' ? 2 : (this.cooling.get(entryLabel(e))?.until ?? 0) > this.now() ? 1 : 0);
    return entries.map((e, i) => [rank(e), i, e]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
  }

  // Doubles per consecutive failure, so a provider that stays down stops costing a slow probe every minute.
  #cool(label, cooldownMs, retryAfterMs = 0) {
    const strikes = (this.cooling.get(label)?.strikes ?? 0) + 1;
    const ms = Math.min(cooldownMs * 2 ** (strikes - 1), 30 * 60_000);
    this.cooling.set(label, { strikes, until: this.now() + Math.max(ms, retryAfterMs) });
  }

  async run(task, entries, attempt, { signal } = {}) {
    const { attempts: maxTries, backoffMs, maxWaitMs, cooldownMs } = this.retry();
    const failures = [];
    let soonest = null;
    for (const entry of this.order(entries)) {
      const label = entryLabel(entry);
      for (let n = 1; n <= maxTries; n++) {
        signal?.throwIfAborted();
        try {
          const value = await attempt(entry, failures);
          this.cooling.delete(label);
          if (failures.length) this.log?.info('chain.recovered', { task, by: label, failures });
          return { value, entry, label, failures };
        } catch (err) {
          if (signal?.aborted) throw signal.reason;
          failures.push({ label, try: n, error: err.message });
          this.log?.warn('chain.failure', { task, label, try: n, error: err.message });
          if (err.retryAfterMs <= LAST_WAIT_MS && !(soonest?.ms <= err.retryAfterMs)) soonest = { entry, label, ms: err.retryAfterMs };
          const wait = err.retryAfterMs ?? backoffMs * 2 ** (n - 1);
          if (!err.retryable || n === maxTries || wait > maxWaitMs) {
            if (err.cooldown) this.#cool(label, cooldownMs, err.retryAfterMs);
            break;
          }
          await sleep(wait, signal);
        }
      }
    }
    if (soonest) {
      this.onWait?.(soonest);
      await sleep(soonest.ms, signal);
      try {
        const value = await attempt(soonest.entry, failures);
        this.cooling.delete(soonest.label);
        return { value, entry: soonest.entry, label: soonest.label, failures };
      } catch (err) {
        if (signal?.aborted) throw signal.reason;
        failures.push({ label: soonest.label, try: maxTries + 1, error: err.message });
      }
    }
    throw new ChainExhaustedError(task, failures);
  }
}
