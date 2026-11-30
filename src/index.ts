import type { Plugin, Provider } from '@elizaos/core';
import { privateKeyToAccount } from 'viem/accounts';
import { getQuoteAction, getTokensAction, tradeAction, tradeStatusAction } from './actions';
import { canTrade, getDefaultSourceChain, getPrivateKey } from './settings';

export const sodaxWalletProvider: Provider = {
  name: 'SODAX_WALLET',
  description: 'The agent wallet SODAX trades are sent from and the default source network',
  get: async (runtime, message) => {
    const privateKey = getPrivateKey(runtime);
    const sourceChain = getDefaultSourceChain(runtime);
    if (!privateKey) {
      return {
        text: `SODAX: read-only mode (quotes, token lists and trade status). Trades start from ${sourceChain} by default; no trading wallet is configured.`,
        values: { sodaxSourceChain: sourceChain },
        data: { sourceChain, canTrade: false },
      };
    }
    const address = privateKeyToAccount(privateKey).address;
    const allowed = canTrade(runtime, message);
    return {
      text: allowed
        ? `SODAX trading wallet: ${address}. Trades start from ${sourceChain} unless the user names another network.`
        : `SODAX trading wallet: ${address}. This sender may not trade (not in SODAX_TRADE_ALLOWED_ENTITIES); quotes, token lists and trade status still work.`,
      values: { sodaxWalletAddress: address, sodaxSourceChain: sourceChain },
      data: { address, sourceChain, canTrade: allowed },
    };
  },
};

export const sodaxPlugin: Plugin = {
  name: 'sodax',
  description: 'Quote and execute same-network and cross-network trades through the SODAX API, and track their status',
  actions: [getTokensAction, getQuoteAction, tradeAction, tradeStatusAction],
  providers: [sodaxWalletProvider],
};

export { getQuoteAction, getTokensAction, tradeAction, tradeStatusAction } from './actions';
export { SodaxClient, type SodaxClientOptions } from './client';
export { listTokens, quote, trade, tradeStatus, type SodaxResult, type TradeParams } from './sodax';
export type * from './types';

export default sodaxPlugin;
