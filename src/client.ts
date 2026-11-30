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
const NOT_ACCEPTED = 0;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface SodaxClientOptions {
  /** Base URL of the SODAX Swaps API. Defaults to https://api.sodax.com/v1/swaps. */
  baseUrl?: string;
  /** Optional SODAX partner API key, sent as the `x-api-key` header. */
  apiKey?: string;
  /** First delay before retrying `POST /submit-tx`, doubled on each attempt (about a minute in total). */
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
      const retryAfter = Number(response.headers.get('retry-after'));
      throw new SodaxApiError(
        `SODAX API ${route} returned ${response.status}: ${message}`,
        response.status,
        Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : undefined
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
        const response = await this.request<{ success?: boolean }>('/submit-tx', body);
        if (response.success === false)
          throw new SodaxApiError('SODAX API /submit-tx did not accept the trade', NOT_ACCEPTED);
        return;
      } catch (error) {
        const status = error instanceof SodaxApiError ? error.status : NOT_ACCEPTED;
        if ((status !== NOT_ACCEPTED && status !== 429 && status < 500) || attempt >= SUBMIT_ATTEMPTS) throw error;
        const retryAfterMs = error instanceof SodaxApiError ? error.retryAfterMs : undefined;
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
