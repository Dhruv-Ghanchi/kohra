// GenAI provider pool: preferred + optional backup, typed failover, per-provider circuit breaker.
//
// Privacy note: when the preferred provider fails with a failover-eligible error, the SAME
// request (question text, household profile flags and the live air facts) is sent to the
// backup provider. Operators who must keep requests with a single vendor should configure only
// one key (or set AI_FAILOVER=off).
import { createAI } from './gemini.js';
import { ProviderError } from './errors.js';

const DEFAULTS = { threshold: 3, transientCooldownMs: 30_000, configCooldownMs: 5 * 60_000 };

/**
 * @param {{ env?: Record<string,string|undefined>, fetchImpl?: typeof fetch, now?: () => number,
 *   breaker?: Partial<typeof DEFAULTS>, log?: Pick<Console,'warn'> }} [options]
 */
export function createProviderPool({ env = process.env, fetchImpl = fetch, now = Date.now, breaker = {}, log = console } = {}) {
  const cfg = { ...DEFAULTS, ...breaker };
  const preferred = String(env.AI_PROVIDER || (env.GEMINI_API_KEY ? 'gemini' : env.GROQ_API_KEY ? 'groq' : 'gemini')).trim().toLowerCase();
  const make = (name) => createAI({
    provider: name,
    apiKey: name === 'groq' ? env.GROQ_API_KEY : env.GEMINI_API_KEY,
    model: (name === 'groq' ? env.GROQ_MODEL : env.GEMINI_MODEL) || undefined,
    backend: env.GEMINI_BACKEND,
    fetchImpl,
  });
  const primary = make(preferred);
  const failoverEnabled = String(env.AI_FAILOVER ?? 'on').toLowerCase() !== 'off';
  const backup = failoverEnabled ? make(preferred === 'groq' ? 'gemini' : 'groq') : null;
  /** @type {import('./types.js').AiClient[]} */
  const configured = [primary, backup].filter((c) => c?.enabled);
  let active = configured[0] ?? primary;

  /** Per-provider breaker state. */
  const circuits = new Map(configured.map((c) => [c, { failures: 0, openUntil: 0 }]));

  const isOpen = (client) => (circuits.get(client)?.openUntil ?? 0) > now();

  function recordSuccess(client) {
    const c = circuits.get(client);
    if (c) { c.failures = 0; c.openUntil = 0; }
  }

  function recordFailure(client, error) {
    const c = circuits.get(client);
    if (!c) return;
    c.failures += 1;
    // Config errors (bad key / unknown model) will not heal by themselves: open immediately.
    const config = !error.transient;
    if (config || c.failures >= cfg.threshold) {
      c.openUntil = now() + (config ? cfg.configCooldownMs : cfg.transientCooldownMs);
      log.warn(`[ai] circuit open for ${client.providerLabel} (${error.kind}) for ${Math.round((c.openUntil - now()) / 1000)} s`);
    }
  }

  /** Active provider first, skipping open circuits; if every circuit is open, try the soonest-to-close one. */
  function order() {
    const all = [active, ...configured.filter((c) => c !== active)];
    const closed = all.filter((c) => !isOpen(c));
    if (closed.length) return closed;
    return [...all].sort((a, b) => circuits.get(a).openUntil - circuits.get(b).openUntil).slice(0, 1);
  }

  /**
   * Runs `fn` against providers in order. Only ProviderError with `failover === true` moves on to
   * the next provider; grounding, output-format, bad-request and refusal errors are returned as-is
   * so the question is not shared with a second vendor for no benefit.
   * @template T
   * @param {(client: import('./types.js').AiClient) => Promise<T>} fn
   * @returns {Promise<{ result: T, provider: string }>}
   */
  async function run(fn) {
    const ordered = order();
    let lastError;
    for (let i = 0; i < ordered.length; i += 1) {
      const client = ordered[i];
      try {
        const result = await fn(client);
        active = client;
        recordSuccess(client);
        return { result, provider: client.provider };
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        lastError.providerLabel = client.providerLabel;
        lastError.providerStatus = client.status();
        const eligible = lastError instanceof ProviderError && lastError.failover;
        if (eligible) recordFailure(client, lastError);
        else recordSuccess(client); // provider answered; the answer itself was unusable
        if (!eligible) throw lastError;
        if (i < ordered.length - 1) {
          log.warn(`[ai] ${client.providerLabel} failed (${lastError.kind}); sending the same request to the backup provider: ${lastError.message}`);
          active = ordered[i + 1];
        }
      }
    }
    throw lastError;
  }

  async function probe() {
    let lastStatus = null;
    for (const client of [active, ...configured.filter((c) => c !== active)]) {
      lastStatus = await client.probe();
      if (lastStatus.lastCall === 'ok') {
        active = client;
        recordSuccess(client);
        return lastStatus;
      }
    }
    return lastStatus;
  }

  /** Label + status for user-facing failure messages. */
  function failure(err) {
    return { label: err?.providerLabel ?? active.providerLabel, status: err?.providerStatus ?? active.status() };
  }

  function circuitState() {
    return configured.map((c) => ({ provider: c.provider, open: isOpen(c), failures: circuits.get(c).failures }));
  }

  return {
    preferred,
    configured,
    get active() { return active; },
    run,
    probe,
    failure,
    circuitState,
  };
}
