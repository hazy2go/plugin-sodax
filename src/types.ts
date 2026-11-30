/** A token SODAX can trade, as returned by `GET /tokens/:chainKey`. */
export interface SodaxToken {
  symbol: string;
  name?: string;
  decimals: number;
  address: string;
  chainKey?: string;
}

/** Tokens keyed by SODAX chain key, as returned by `GET /tokens`. */
export type SodaxTokensByChain = Record<string, SodaxToken[]>;

/** Body of `POST /quote`. */
export interface SodaxQuoteRequest {
  tokenSrc: string;
  tokenSrcChainKey: string;
  tokenDst: string;
  tokenDstChainKey: string;
  amount: string;
  quoteType: 'exact_input';
}

/** Body of `POST /intents`, `POST /allowance/check` and `POST /approve`. */
export interface SodaxIntentRequest {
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
export interface SodaxEvmTx {
  from?: string;
  to: string;
  value?: string;
  data: string;
}

/** Hub representation of a trade intent, as returned by `POST /intents`. */
export interface SodaxIntent {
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
export interface SodaxCreateIntentResponse {
  tx: SodaxEvmTx;
  intent: SodaxIntent;
  relayData: { payload: string };
}

/** Response of `POST /approve`. `resetTx` is present when the allowance must be set to zero first. */
export interface SodaxApproveResponse {
  tx: SodaxEvmTx;
  resetTx?: SodaxEvmTx;
}

/** Response of `GET /submit-tx/status`. */
export interface SodaxTradeStatusResponse {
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
export interface SodaxWallet {
  address: string;
  sendTransaction(tx: { to: `0x${string}`; data: `0x${string}`; value: bigint }): Promise<`0x${string}`>;
  waitForReceipt(hash: `0x${string}`): Promise<{ success: boolean }>;
}
