import { Action, Plugin, Provider } from '@elizaos/core';

declare const getTokensAction: Action;
declare const getQuoteAction: Action;
declare const tradeAction: Action;
declare const tradeStatusAction: Action;

/** A token SODAX can trade, as returned by `GET /tokens/:chainKey`. */
interface SodaxToken {
    symbol: string;
    name?: string;
    decimals: number;
    address: string;
    chainKey?: string;
}
/** Tokens keyed by SODAX chain key, as returned by `GET /tokens`. */
type SodaxTokensByChain = Record<string, SodaxToken[]>;
/** Body of `POST /quote`. */
interface SodaxQuoteRequest {
    tokenSrc: string;
    tokenSrcChainKey: string;
    tokenDst: string;
    tokenDstChainKey: string;
    amount: string;
    quoteType: 'exact_input';
}
/** Body of `POST /intents`, `POST /allowance/check` and `POST /approve`. */
interface SodaxIntentRequest {
    srcChainKey: string;
    dstChainKey: string;
    inputToken: string;
    outputToken: string;
    inputAmount: string;
    minOutputAmount: string;
    deadline: string;
    allowPartialFill: boolean;
    srcAddress: string;
    dstAddress: string;
    solver: string;
    data: string;
}
/** Unsigned EVM transaction built by the SODAX API. */
interface SodaxEvmTx {
    from?: string;
    to: string;
    value?: string;
    data: string;
}
/** Hub representation of a trade intent, as returned by `POST /intents`. */
interface SodaxIntent {
    inputAmount?: string;
    minOutputAmount?: string;
    allowPartialFill?: boolean;
    srcAddress?: string;
    dstAddress?: string;
    solver?: string;
    data?: string;
    [key: string]: unknown;
}
/** Response of `POST /intents`. */
interface SodaxCreateIntentResponse {
    tx: SodaxEvmTx;
    intent: SodaxIntent;
    relayData: {
        payload: string;
    };
}
/** Response of `POST /approve`. `resetTx` is present when the allowance must be set to zero first. */
interface SodaxApproveResponse {
    tx: SodaxEvmTx;
    resetTx?: SodaxEvmTx;
}
/** Response of `GET /submit-tx/status`. */
interface SodaxTradeStatusResponse {
    success?: boolean;
    data?: {
        txHash?: string;
        srcChainKey?: string;
        status?: string;
        failedAtStep?: string;
        failureReason?: string;
        userMessage?: string;
        intentCancelled?: boolean;
        result?: {
            dstIntentTxHash?: string;
            intent_hash?: string;
            fillTxHash?: string;
        };
    };
}
/** The signing wallet a trade needs. The plugin's default implementation wraps viem. */
interface SodaxWallet {
    address: string;
    sendTransaction(tx: {
        to: `0x${string}`;
        data: `0x${string}`;
        value: bigint;
    }): Promise<`0x${string}`>;
    waitForReceipt(hash: `0x${string}`): Promise<{
        success: boolean;
    }>;
}

interface SodaxClientOptions {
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
declare class SodaxClient {
    #private;
    readonly baseUrl: string;
    constructor(options?: SodaxClientOptions);
    request<T>(path: string, body?: unknown): Promise<T>;
    getAllTokens(): Promise<SodaxTokensByChain>;
    getTokens(chainKey: string): Promise<SodaxToken[]>;
    getQuote(request: SodaxQuoteRequest): Promise<bigint>;
    getDeadline(offsetSeconds: number): Promise<string>;
    createIntent(request: SodaxIntentRequest): Promise<SodaxCreateIntentResponse>;
    hasAllowance(request: SodaxIntentRequest): Promise<boolean>;
    approve(request: SodaxIntentRequest): Promise<SodaxApproveResponse>;
    submitTx(body: {
        txHash: string;
        srcChainKey: string;
        walletAddress: string;
        intent: SodaxIntent;
        relayData: string;
    }): Promise<void>;
    getTradeStatus(txHash: string, srcChainKey: string): Promise<SodaxTradeStatusResponse>;
}

/** Text for the agent's reply plus structured data for action chaining. */
interface SodaxResult {
    text: string;
    data: Record<string, unknown>;
    values?: Record<string, string>;
    /** False when the action did not complete, e.g. a trade that was sent but not relayed. Defaults to true. */
    success?: boolean;
}
interface TradeParams {
    sourceChainKey: string;
    destinationChainKey: string;
    inputToken: string;
    outputToken: string;
    amount: string;
}
/** Lists the tokens SODAX supports on one network, or every network when `chainKey` is `all`. */
declare function listTokens(client: SodaxClient, chainKey: string): Promise<SodaxResult>;
/** Gets a read-only quote for a same-network or cross-network trade. */
declare function quote(client: SodaxClient, params: TradeParams): Promise<SodaxResult>;
/**
 * Executes a trade: quote, slippage, `POST /intents`, allowance check and approval when needed,
 * the create-intent transaction from the agent wallet, then `POST /submit-tx` so SODAX relays
 * the intent to a permissioned solver within the SODAX system.
 */
declare function trade(client: SodaxClient, wallet: SodaxWallet, params: TradeParams & {
    destinationAddress?: string;
    slippageBps: number;
    sonicRpcUrl?: string;
}): Promise<SodaxResult>;
/** Reports the status of a trade from its source-network transaction hash. */
declare function tradeStatus(client: SodaxClient, txHash: string, sourceChainKey: string): Promise<SodaxResult>;

declare const sodaxWalletProvider: Provider;
declare const sodaxPlugin: Plugin;

export { type SodaxApproveResponse, SodaxClient, type SodaxClientOptions, type SodaxCreateIntentResponse, type SodaxEvmTx, type SodaxIntent, type SodaxIntentRequest, type SodaxQuoteRequest, type SodaxResult, type SodaxToken, type SodaxTokensByChain, type SodaxTradeStatusResponse, type SodaxWallet, type TradeParams, sodaxPlugin as default, getQuoteAction, getTokensAction, listTokens, quote, sodaxPlugin, sodaxWalletProvider, trade, tradeAction, tradeStatus, tradeStatusAction };
