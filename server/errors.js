// Typed AI errors. The provider pool uses `failover` to decide whether a second provider
// may see the same question/profile, and `transient` to choose a circuit-breaker cooldown.

/** A request problem with an HTTP status and a message that is safe to show the client. */
export class HttpError extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** The model answered, but its numbers or health advice failed Kohra's grounding checks. */
export class GroundingError extends Error {}

/** The model answered, but not in the required structured format. */
export class ModelOutputError extends Error {}

/**
 * @typedef {'network'|'timeout'|'rate_limited'|'server_error'|'empty'|'invalid_response'
 *   |'auth'|'not_found'|'bad_request'|'refused'} ProviderErrorKind
 */

/** Provider could not produce an answer right now; another provider may succeed. */
const TRANSIENT = new Set(['network', 'timeout', 'rate_limited', 'server_error', 'empty', 'invalid_response']);
/** Provider is misconfigured (key, billing, model id); retrying it soon will not help, but a backup can. */
const CONFIG = new Set(['auth', 'not_found']);

/** The provider failed to return a usable answer (transport, HTTP or empty body). */
export class ProviderError extends Error {
  /**
   * @param {string} message
   * @param {{ kind: ProviderErrorKind, statusCode?: number, provider?: string }} info
   */
  constructor(message, { kind, statusCode, provider } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.kind = kind;
    if (statusCode != null) this.statusCode = statusCode;
    if (provider) this.provider = provider;
  }

  /** Short-lived failure: safe to retry later and to fail over now. */
  get transient() { return TRANSIENT.has(this.kind); }

  /**
   * Whether the request may be sent to the alternate provider. Bad requests and refusals are
   * not resent: they would duplicate model calls and share the question for no benefit.
   */
  get failover() { return TRANSIENT.has(this.kind) || CONFIG.has(this.kind); }
}

// Google AI Studio answers an invalid or expired key with HTTP 400 (reason API_KEY_INVALID), not 401.
const INVALID_KEY = /API[_ ]KEY[_ ]INVALID|API key not valid|API key expired|API_KEY_EXPIRED/i;

/**
 * Maps an HTTP status from a provider to a ProviderErrorKind.
 * @param {number} status
 * @param {string} [message] raw provider error text, used to recognise key errors sent as 400
 */
export function kindForStatus(status, message = '') {
  if (status === 408) return 'timeout';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'server_error';
  if (status === 401 || status === 403) return 'auth';
  if (status === 404) return 'not_found';
  if (status === 400 && INVALID_KEY.test(message)) return 'auth';
  return 'bad_request';
}

/** Maps a fetch/SDK transport exception to a ProviderErrorKind. */
export function kindForTransport(error) {
  return error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'timeout' : 'network';
}
