import { REQUEST_TIMEOUT_MS, SODAX_API_URL } from './constants';
import type {
  SodaxApproveResponse,
  SodaxCreateIntentResponse,
  SodaxIntent,
  SodaxIntentRequest,
  SodaxQuoteRequest,
  SodaxToken,
  SodaxTokensByChain,
  SodaxTradeStatusResponse,
} from './types';

/** Error from the SODAX API, with the HTTP status. */
export class SodaxApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfterMs?: number
  ) {
    super(message);
  }
}

const SUBMIT_ATTEMPTS = 7;
const MAX_RETRY_DELAY_MS = 30_000;

/** Parses a `Retry-After` header (seconds or an HTTP date) into milliseconds. */
export function parseRetryAfter(value: string | null | undefined): number | undefined {
  if (!value) return undefined;
  if (/^\d+(\.\d+)?$/.test(value.trim())) return Math.round(Number(value.trim()) * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

/**
 * Whether a failed `POST /submit-tx` may be retried: rate limits (429), server errors (5xx), and
 * network failures or timeouts from `fetch`. Anything else, such as a non-JSON answer, is final.
 */
function isRetryable(error: unknown): boolean {
  if (error instanceof SodaxApiError) return error.status === 429 || error.status >= 500;
  const name = (error as { name?: string } | undefined)?.name;
  return error instanceof TypeError || name === 'AbortError' || name === 'TimeoutError';
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface SodaxClientOptions {
  /** Base URL of the SODAX Swaps API. Defaults to https://api.sodax.com/v1/swaps. */
  baseUrl?: string;
  /** Optional SODAX partner API key, sent as the `x-api-key` header. */
  apiKey?: string;
  /**
   * First delay before retrying `POST /submit-tx` on 429, 5xx or a network error, doubled on each attempt
   * (about a minute in total). A `Retry-After` header takes precedence.
   */
  retryDelayMs?: number;
}

/** Minimal client for the public SODAX Swaps HTTP API, built on `fetch`. */
export class SodaxClient {
  readonly baseUrl: string;
  readonly #apiKey?: string;
  readonly #retryDelayMs: number;

  constructor(options: SodaxClientOptions = {}) {
    this.baseUrl = (options.baseUrl || SODAX_API_URL).replace(/\/+$/, '');
    this.#apiKey = options.apiKey || undefined;
    this.#retryDelayMs = options.retryDelayMs ?? 1000;
  }

  async request<T>(path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.#apiKey) headers['x-api-key'] = this.#apiKey;

    const response = await fetch(`${this.baseUrl}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    const text = await response.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = undefined;
    }

    const route = path.split('?')[0];
    if (!response.ok) {
      const message =
        json && typeof json === 'object' && 'message' in json
          ? String((json as { message: unknown }).message)
          : text.slice(0, 200);
      throw new SodaxApiError(
        `SODAX API ${route} returned ${response.status}: ${message}`,
        response.status,
        parseRetryAfter(response.headers.get('retry-after'))
      );
    }
    if (json === undefined) {
      throw new Error(`SODAX API ${route} returned a non-JSON response`);
    }
    return json as T;
  }

  getAllTokens(): Promise<SodaxTokensByChain> {
    return this.request<SodaxTokensByChain>('/tokens');
  }

  async getTokens(chainKey: string): Promise<SodaxToken[]> {
    const tokens = await this.request<SodaxToken[]>(`/tokens/${encodeURIComponent(chainKey)}`);
    return Array.isArray(tokens) ? tokens : [];
  }

  async getQuote(request: SodaxQuoteRequest): Promise<bigint> {
    const quote = await this.request<{ quotedAmount?: string }>('/quote', request);
    if (!quote.quotedAmount || !/^\d+$/.test(quote.quotedAmount)) {
      throw new Error('SODAX API returned no quoted amount');
    }
    return BigInt(quote.quotedAmount);
  }

  async getDeadline(offsetSeconds: number): Promise<string> {
    const { deadline } = await this.request<{ deadline: string | number }>(`/deadline?offsetSeconds=${offsetSeconds}`);
    if (deadline === undefined || !/^\d+$/.test(String(deadline))) {
      throw new Error('SODAX API returned no deadline');
    }
    return String(deadline);
  }

  createIntent(request: SodaxIntentRequest): Promise<SodaxCreateIntentResponse> {
    return this.request<SodaxCreateIntentResponse>('/intents', request);
  }

  async hasAllowance(request: SodaxIntentRequest): Promise<boolean> {
    const { valid } = await this.request<{ valid: boolean }>('/allowance/check', request);
    return valid === true;
  }

  approve(request: SodaxIntentRequest): Promise<SodaxApproveResponse> {
    return this.request<SodaxApproveResponse>('/approve', request);
  }

  async submitTx(body: {
    txHash: string;
    srcChainKey: string;
    walletAddress: string;
    intent: SodaxIntent;
    relayData: string;
  }): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        const response = await this.request<{ success?: boolean; message?: string }>('/submit-tx', body);
        if (response.success === false) {
          throw new Error(`SODAX API /submit-tx did not accept the trade: ${response.message ?? 'no reason given'}`);
        }
        return;
      } catch (error) {
        if (!isRetryable(error) || attempt >= SUBMIT_ATTEMPTS) throw error;
        const retryAfterMs = error instanceof SodaxApiError ? error.retryAfterMs : undefined;
        // A longer wait than the cap ends the retries; the caller keeps the hash and the body.
        if (retryAfterMs !== undefined && retryAfterMs > MAX_RETRY_DELAY_MS) throw error;
        await sleep(Math.min(retryAfterMs ?? this.#retryDelayMs * 2 ** (attempt - 1), MAX_RETRY_DELAY_MS));
      }
    }
  }

  getTradeStatus(txHash: string, srcChainKey: string): Promise<SodaxTradeStatusResponse> {
    return this.request<SodaxTradeStatusResponse>(
      `/submit-tx/status?txHash=${encodeURIComponent(txHash)}&srcChainKey=${encodeURIComponent(srcChainKey)}`
    );
  }
}
